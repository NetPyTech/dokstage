#!/usr/bin/env node
// usage: node .dokstage/stage.mjs "<stage name>" [--soft] -- <cmd> [args...]
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stateDir } from './state-dir.mjs';

export const USAGE = 'usage: node .dokstage/stage.mjs "<stage name>" [--soft] [--ok-exit=<codes>] [--findings-exit=<code>] [--hide=<regex>] -- <command> [args...]';

export function normalizeScanMode(value) {
  const mode = String(value ?? '').trim().toLowerCase();
  if (mode === '') return 'warn';
  return mode === 'warn' || mode === 'block' ? mode : null;
}

// Values of the repository secrets handed to custom steps (and the Dokploy URL, which is a secret too); used to scrub the emailed log.
const SECRET_NAME = /(API_KEY|TOKEN|SECRET|PASSWORD|PASSWD)/i;

export function secretValuesFrom(env) {
  let fromSteps = [];
  try {
    fromSteps = Object.values(JSON.parse(env.DOKSTAGE_SECRETS || '{}')).filter((v) => typeof v === 'string' && v.length >= 6);
  } catch {
    // not JSON: nothing to scrub from it
  }
  // stages such as the Dokploy deploy get their secrets as individual env vars
  const fromEnv = Object.entries(env).filter(([k, v]) => k !== 'DOKSTAGE_SECRETS' && (SECRET_NAME.test(k) || k === 'DOKPLOY_URL') && typeof v === 'string' && v.length >= 8).map(([, v]) => v);
  return [...new Set([...fromSteps, ...fromEnv])].sort((a, b) => b.length - a.length);
}

export function parseStageArgs(argv) {
  const sep = argv.indexOf('--');
  if (sep < 1 || sep === argv.length - 1) throw new Error(USAGE);
  const [name, ...flags] = argv.slice(0, sep);
  const [cmd, ...args] = argv.slice(sep + 1);
  const okExit = (flags.find((f) => f.startsWith('--ok-exit='))?.slice(10) ?? '').split(',').filter(Boolean).map(Number).filter(Number.isInteger);
  const fe = flags.find((f) => f.startsWith('--findings-exit='))?.slice(16);
  const findingsExit = fe !== undefined && Number.isInteger(Number(fe)) ? Number(fe) : undefined;
  return { name, soft: flags.includes('--soft'), okExit, findingsExit, hide: flags.find((f) => f.startsWith('--hide='))?.slice(7), cmd, args };
}

export function runStage(name, cmd, args, { tempDir, soft = false, scanMode = 'warn', quiet = false, redact = [], hide, okExit = [], findingsExit = 1, maxLogBytes = 5_000_000, stdout = process.stdout, stderr = process.stderr }) {
  mkdirSync(tempDir, { recursive: true });
  // never report a stale failure or log from an earlier stage/job; and note what is running, so a job that is
  // cancelled or times out mid-stage can name that stage instead of blaming an old one
  rmSync(join(tempDir, 'failed-step.txt'), { force: true });
  rmSync(join(tempDir, 'last-stage.log'), { force: true });
  writeFileSync(join(tempDir, 'running-stage.txt'), name);
  return new Promise((resolve) => {
    const mode = normalizeScanMode(scanMode);
    const say = (s) => {
      if (!quiet) stdout.write(s);
    };
    let output = `▶ ${name}\n`;
    let truncated = false;
    const append = (s) => {
      output += s;
      if (output.length > maxLogBytes * 2) {
        // trim in big steps so a very chatty tool does not copy the whole buffer on every chunk
        output = output.slice(-maxLogBytes);
        truncated = true;
      }
    };
    say(output);

    // --hide: drop whole lines matching a regex (e.g. TruffleHog's "Raw result: <live secret>") before they
    // reach the console or the emailed log. Output is line-buffered so a match split across chunks is caught.
    const hideRe = hide ? new RegExp(hide) : null;
    const filters = [];
    const lineFilter = (emit) => {
      let pending = '';
      const f = {
        push(chunk) {
          if (!hideRe) return emit(chunk);
          pending += chunk;
          const lines = pending.split('\n');
          pending = lines.pop();
          for (const l of lines) emit(`${hideRe.test(l) ? '[line hidden]' : l}\n`);
        },
        flush() {
          if (pending) emit(hideRe.test(pending) ? '[line hidden]' : pending);
          pending = '';
        },
      };
      filters.push(f);
      return f;
    };

    let done = false;
    let child;
    const signals = ['SIGINT', 'SIGTERM'];
    const forward = (sig) => () => child?.kill(sig);
    const handlers = signals.map((s) => [s, forward(s)]);
    const finish = (status) => {
      if (done) return;
      done = true;
      for (const [s, h] of handlers) process.off(s, h);
      for (const f of filters) f.flush();
      let code = status;
      if (soft && mode === null) {
        const msg = `\n${name}: SCAN_MODE must be "warn" or "block" (got "${scanMode}")\n`;
        append(msg);
        say(msg);
        code = 1;
      } else if (soft && code !== 0) {
        // Soft (scanner) stages: the findings code (1 by default; Trivy is run with 3 because it also exits 1 on a crash) = findings, an allow-listed code = "nothing to scan" (e.g. OSV exits 128
        // without lockfiles). Anything else (docker daemon/pull errors 125-127, crashes, signals) means the tool
        // did not run, which must never look like a clean scan, whatever SCAN_MODE says.
        let msg = '';
        if (okExit.includes(code)) {
          msg = `\n${name}: nothing to scan (exit ${code})\n`;
          code = 0;
        } else if (code !== findingsExit) {
          msg = `\n✖ ${name}: the tool failed to run (exit ${code}); this is not a scan result\n`;
        } else if (mode !== 'block') {
          msg = `\n⚠ ${name} reported findings but SCAN_MODE=${mode}; continuing\n`;
          code = 0;
        }
        append(msg);
        say(msg);
      }
      if (output.length > maxLogBytes) {
        output = output.slice(-maxLogBytes);
        truncated = true;
      }
      let text = truncated ? `[log truncated to the last ${maxLogBytes} characters]\n${output}` : output;
      for (const secret of redact) text = text.split(secret).join('***');
      writeFileSync(join(tempDir, 'last-stage.log'), text);
      if (code !== 0) writeFileSync(join(tempDir, 'failed-step.txt'), name);
      rmSync(join(tempDir, 'running-stage.txt'), { force: true });
      resolve(code);
    };

    try {
      child = spawn(cmd, args, { stdio: ['inherit', 'pipe', 'pipe'] });
    } catch (e) {
      append(`${e.message}\n`);
      finish(127);
      return;
    }
    for (const [s, h] of handlers) process.on(s, h);
    const tap = (stream, sink) => {
      stream.setEncoding('utf8');
      const f = lineFilter((s) => {
        append(s);
        if (!quiet) sink.write(s);
      });
      stream.on('data', (d) => f.push(d));
    };
    tap(child.stdout, stdout);
    tap(child.stderr, stderr);
    child.on('error', (e) => {
      append(`${e.message}\n`);
      finish(127);
    });
    child.on('close', (status) => finish(status ?? 129)); // null = killed by a signal
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let parsed;
  try {
    parsed = parseStageArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  const { name, soft, hide, okExit, findingsExit, cmd, args } = parsed;
  process.exit(await runStage(name, cmd, args, { tempDir: stateDir(process.env), soft, hide, okExit, findingsExit, scanMode: process.env.SCAN_MODE, redact: secretValuesFrom(process.env) }));
}
