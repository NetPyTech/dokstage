#!/usr/bin/env node
// usage: node .dokstage/stage.mjs "<stage name>" [--scan] -- <cmd> [args...]
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stateDir } from './state-dir.mjs';

export const USAGE = 'usage: node .dokstage/stage.mjs "<stage name>" [--scan] [--ok-exit=<codes>] [--findings-exit=<codes>] [--hide=<regex>] -- <command> [args...]';

// One line per finished command; the email is built from these.
export const recordsFile = (tempDir) => join(tempDir, 'stages.jsonl');

export function readStages(tempDir) {
  const file = recordsFile(tempDir);
  if (!existsSync(file)) return [];
  const byId = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      continue; // cut off by a killed job: report the rest
    }
    const seen = byId.get(r.id); // two commands under one stage name: one entry, and a failure sticks
    if (!seen) byId.set(r.id, r);
    else byId.set(r.id, { ...seen, status: seen.status === 'failed' ? 'failed' : r.status, log: `${seen.log}${r.log}` });
  }
  return [...byId.values()];
}

// Values of the repository secrets handed to custom steps (and the Dokploy URL and application ID, which are secrets too); used to scrub the emailed log.
const SECRET_NAME = /(API_KEY|TOKEN|SECRET|PASSWORD|PASSWD)/i;

export function secretValuesFrom(env) {
  let fromSteps = [];
  try {
    fromSteps = Object.values(JSON.parse(env.DOKSTAGE_SECRETS || '{}')).filter((v) => typeof v === 'string' && v.length >= 6);
  } catch {
    // not JSON: nothing to scrub from it
  }
  // stages such as the Dokploy deploy get their secrets as individual env vars
  const fromEnv = Object.entries(env).filter(([k, v]) => k !== 'DOKSTAGE_SECRETS' && (SECRET_NAME.test(k) || k === 'DOKPLOY_URL' || k === 'DOKPLOY_APPLICATION_ID') && typeof v === 'string' && v.length >= 8).map(([, v]) => v);
  return [...new Set([...fromSteps, ...fromEnv])].sort((a, b) => b.length - a.length);
}

export function parseStageArgs(argv) {
  const sep = argv.indexOf('--');
  if (sep < 1 || sep === argv.length - 1) throw new Error(USAGE);
  const [name, ...flags] = argv.slice(0, sep);
  const [cmd, ...args] = argv.slice(sep + 1);
  const okExit = (flags.find((f) => f.startsWith('--ok-exit='))?.slice(10) ?? '').split(',').filter(Boolean).map(Number).filter(Number.isInteger);
  const fe = flags.find((f) => f.startsWith('--findings-exit='))?.slice(16);
  const feList = (fe ?? '').split(',').filter(Boolean).map(Number).filter(Number.isInteger);
  const findingsExit = feList.length ? feList : undefined;
  return { name, scan: flags.includes('--scan'), okExit, findingsExit, hide: flags.find((f) => f.startsWith('--hide='))?.slice(7), cmd, args };
}

export function runStage(name, cmd, args, { tempDir, id = name, env, scan = false, quiet = false, redact = [], hide, okExit = [], findingsExit = 1, maxLogBytes = 5_000_000, exitGraceMs = 2000, stdout = process.stdout, stderr = process.stderr }) {
  mkdirSync(tempDir, { recursive: true });
  // note what is running, so a job that is cancelled or times out mid-stage can name that stage
  writeFileSync(join(tempDir, 'running-stage.txt'), `${name}\n${id}`);
  return new Promise((resolve) => {
    const say = (s) => {
      if (!quiet) stdout.write(s);
    };
    let output = `▶ ${name}\n`;
    let truncated = false;
    // redact before any cut: a cut inside a secret would leave a tail that no longer matches it
    const scrub = (t) => redact.reduce((acc, secret) => acc.split(secret).join('***'), t);
    const append = (s) => {
      output += s;
      if (output.length > maxLogBytes * 2) {
        // trim in big steps so a very chatty tool does not copy the whole buffer on every chunk
        output = scrub(output).slice(-maxLogBytes);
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
      // a hidden value can span lines (TruffleHog prints a private key's Raw result over many): keep hiding
      // to the end of a PEM block, else until a blank line or the next "Field: " line
      let hiding = false;
      let pem = false;
      const field = /^\s*[A-Z][A-Za-z0-9 ]*: /;
      const hidden = (l) => {
        if (hideRe.test(l)) {
          hiding = true;
          pem = /-----BEGIN [A-Z0-9 ]+-----/.test(l) && !/-----END [A-Z0-9 ]+-----/.test(l);
          return true;
        }
        // a field line also ends a PEM block (base64 has no ": "), so a block without its END line cannot hide the rest of the log
        if (pem && !field.test(l)) {
          pem = !/-----END [A-Z0-9 ]+-----/.test(l);
          return true;
        }
        pem = false;
        if (hiding && l.trim() && !field.test(l)) return true;
        hiding = false;
        return false;
      };
      const f = {
        push(chunk) {
          if (!hideRe) return emit(chunk);
          pending += chunk;
          const lines = pending.split('\n');
          pending = lines.pop();
          for (const l of lines) emit(`${hidden(l) ? '[line hidden]' : l}\n`);
        },
        flush() {
          if (pending) emit(hidden(pending) ? '[line hidden]' : pending);
          pending = '';
        },
      };
      filters.push(f);
      return f;
    };

    let done = false;
    let child;
    const signals = ['SIGINT', 'SIGTERM'];
    let signalled = false;
    const forward = (sig) => () => {
      signalled = true;
      child?.kill(sig);
    };
    const handlers = signals.map((s) => [s, forward(s)]);
    const finish = (status) => {
      if (done) return;
      done = true;
      for (const [s, h] of handlers) process.off(s, h);
      for (const f of filters) f.flush();
      let code = status;
      // An allow-listed code means "nothing to scan" (OSV exits 128 without lockfiles). For a scanner, any code other
      // than a findings code (default 1; others where the tool also exits 1 on a crash, e.g. Trivy 3, zizmor 11-14) means the tool did not run.
      if (okExit.includes(code)) {
        const msg = `\n${name}: nothing to scan (exit ${code})\n`;
        code = 0;
        append(msg);
        say(msg);
      } else if (scan && code !== 0 && ![findingsExit].flat().includes(code)) {
        const msg = `\n✖ ${name}: the tool failed to run (exit ${code}); this is not a scan result\n`;
        append(msg);
        say(msg);
      }
      output = scrub(output);
      if (output.length > maxLogBytes) {
        output = output.slice(-maxLogBytes);
        truncated = true;
      }
      const text = truncated ? `[log truncated to the last ${maxLogBytes} characters]\n${output}` : output;
      // a cancelled job: keep running-stage.txt so notify names this stage as the one that was stopped
      const result = signalled ? 'cancelled' : code === 0 ? 'passed' : 'failed';
      appendFileSync(recordsFile(tempDir), `${JSON.stringify({ id, name, status: result, log: text })}\n`);
      if (!signalled) rmSync(join(tempDir, 'running-stage.txt'), { force: true });
      resolve(code);
    };

    try {
      child = spawn(cmd, args, { stdio: ['inherit', 'pipe', 'pipe'], env });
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
    // a command that leaves a process in the background (`npm start &`) keeps the output pipes open, and 'close'
    // would wait for that process; stop waiting shortly after the command itself has exited
    child.on('exit', (status) => {
      setTimeout(() => {
        if (done) return;
        child.stdout.destroy();
        child.stderr.destroy();
        const msg = `\n${name}: a background process it started is still running; its later output is not shown\n`;
        append(msg);
        say(msg);
        finish(status ?? 129);
      }, exitGraceMs).unref();
    });
  });
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  let parsed;
  try {
    parsed = parseStageArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
  const { name, scan, hide, okExit, findingsExit, cmd, args } = parsed;
  process.exit(await runStage(name, cmd, args, { tempDir: stateDir(process.env), scan, hide, okExit, findingsExit, redact: secretValuesFrom(process.env) }));
}
