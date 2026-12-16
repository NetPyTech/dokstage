import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWaitDeploy } from '../templates/runtime/wait-deploy.mjs';
import { checkHealth, runHealth } from '../templates/runtime/health-check.mjs';
import { runStage } from '../templates/runtime/stage.mjs';
import { parseRecipients, buildEmail, sendEmail, runNotify } from '../templates/runtime/notify.mjs';

const quiet = { log: () => {}, sleep: async () => {} };

test('runWaitDeploy snapshots known ids before deploying, returns 0 on done and 1 on error', async () => {
  for (const [final, code] of [['done', 0], ['error', 1]]) {
    const calls = [];
    let polls = 0;
    const client = {
      listDeployments: async () => {
        calls.push('list');
        return polls++ === 0 ? [{ deploymentId: 'old', status: 'done' }] : [{ deploymentId: 'old', status: 'done' }, { deploymentId: 'new', status: final }];
      },
      deploy: async () => calls.push('deploy'),
    };
    const rc = await runWaitDeploy({ DOKPLOY_APPLICATION_ID: 'app1' }, client, quiet);
    assert.equal(rc, code);
    assert.deepEqual(calls.slice(0, 2), ['list', 'deploy']);
  }
});

test('runWaitDeploy fails naming the variable when DOKPLOY_APPLICATION_ID is missing', async () => {
  const logs = [];
  assert.equal(await runWaitDeploy({}, {}, { ...quiet, log: (m) => logs.push(m) }), 1);
  assert.match(logs.join(), /DOKPLOY_APPLICATION_ID/);
});

test('checkHealth retries then succeeds, and returns false after the attempts', async () => {
  let n = 0;
  const flaky = async () => ({ ok: ++n >= 3 });
  assert.equal(await checkHealth({ url: 'http://x', fetchImpl: flaky, attempts: 5, sleep: async () => {} }), true);
  assert.equal(n, 3);
  const down = async () => { throw new Error('refused'); };
  assert.equal(await checkHealth({ url: 'http://x', fetchImpl: down, attempts: 2, sleep: async () => {} }), false);
});

test('runHealth exits 1 naming HEALTH_URL when it is unset', async () => {
  const logs = [];
  assert.equal(await runHealth({}, { log: (m) => logs.push(m) }), 1);
  assert.match(logs.join(), /HEALTH_URL/);
});

const tmp = () => mkdtempSync(join(tmpdir(), 'stage-'));

test('runStage records each stage with its own output and result', async () => {
  const tempDir = tmp();
  assert.equal(await runStage('first', 'bash', ['-c', 'echo one'], { tempDir, quiet: true }), 0);
  assert.equal(await runStage('second', 'bash', ['-c', 'echo two; exit 2'], { tempDir, quiet: true }), 2);
  const [first, second] = readStages(tempDir);
  assert.deepEqual([first.status, second.status], ['passed', 'failed']);
  assert.match(second.log, /two/);
  assert.doesNotMatch(second.log, /one/);
});

test('parseRecipients accepts comma, JSON-array and mixed separators', () => {
  const want = ['a@x.com', 'b@x.com'];
  assert.deepEqual(parseRecipients('a@x.com, b@x.com'), want);
  assert.deepEqual(parseRecipients('["a@x.com","b@x.com"]'), want);
  assert.deepEqual(parseRecipients('a@x.com; b@x.com'), want);
  assert.deepEqual(parseRecipients(''), []);
});

const base = { repo: 'o/r', branch: 'staging', sha: 'abcdef1234567', runUrl: 'https://gh/run', commitMsg: 'msg', author: 'me' };

test('buildEmail marks failures and HTML-escapes the log tail', () => {
  const e = buildEmail({ ...base, status: 'failure', failedStep: 'Step <1>', logTail: '<script>alert(1)</script>' });
  assert.match(e.subject, /^🚨 \[FAILED\]/);
  assert.match(e.html, /&lt;script&gt;/);
  assert.doesNotMatch(e.html, /<script>/);
  assert.match(buildEmail({ ...base, status: 'success' }).subject, /^✅ \[PASSED\]/);
});

test('sendEmail posts Bearer auth and a JSON body with a to array', async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, text: async () => '{"id":"1"}' }; };
  await sendEmail({ apiKey: 'K', from: 'f@x.com', to: ['a@x.com'], subject: 's', html: 'h', fetchImpl });
  assert.equal(seen.url, 'https://api.resend.com/emails');
  assert.equal(seen.init.headers.Authorization, 'Bearer K');
  assert.deepEqual(JSON.parse(seen.init.body).to, ['a@x.com']);
});

test('sendEmail throws with the response body on failure', async () => {
  const fetchImpl = async () => ({ ok: false, status: 422, text: async () => 'bad from' });
  await assert.rejects(sendEmail({ apiKey: 'K', from: 'f', to: ['a@x.com'], subject: 's', html: 'h', fetchImpl }), /bad from/);
});

test('runNotify returns 0 without calling fetch when RESEND_API_KEY or recipients are missing', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; };
  assert.equal(await runNotify({}, { fetchImpl, log: () => {} }), 0);
  assert.equal(await runNotify({ RESEND_API_KEY: 'k' }, { fetchImpl, log: () => {} }), 0);
  assert.equal(called, false);
});

import { main as runStepsMain } from '../templates/runtime/run-steps.mjs';
import { stateDir } from '../templates/runtime/state-dir.mjs';
import { tmpdir as osTmpdir } from 'node:os';

test('run-steps rejects a missing or unknown --after instead of silently running nothing', async () => {
  const errors = [];
  const orig = console.error;
  console.error = (m) => errors.push(m);
  try {
    assert.equal(await runStepsMain([], {}), 1);
    assert.equal(await runStepsMain(['--after=tset'], {}), 1);
  } finally {
    console.error = orig;
  }
  assert.match(errors.join('\n'), /--after/);
  assert.match(errors.join('\n'), /checks/);
});

test('stateDir uses RUNNER_TEMP when set and the OS temp dir otherwise, never the repo workspace', () => {
  assert.equal(stateDir({ RUNNER_TEMP: '/runner/tmp' }), '/runner/tmp/dokstage');
  assert.equal(stateDir({}), join(osTmpdir(), 'dokstage'));
});

import { parseStageArgs, secretValuesFrom, readStages } from '../templates/runtime/stage.mjs';

test('stage log redacts declared secret values (the log is emailed unmasked)', async () => {
  const tempDir = tmp();
  await runStage('steps', 'bash', ['-c', 'echo "leaked s3cr3t-value-123 here"; exit 1'], { tempDir, quiet: true, redact: ['s3cr3t-value-123'] });
  const log = readStages(tempDir)[0].log;
  assert.equal(log.includes('s3cr3t-value-123'), false);
  assert.match(log, /leaked \*\*\* here/);
  assert.deepEqual(secretValuesFrom({ DOKSTAGE_SECRETS: JSON.stringify({ A: 'longenough1', B: 'x', C: '' }) }), ['longenough1']);
  assert.deepEqual(secretValuesFrom({ DOKSTAGE_SECRETS: 'not json' }), []);
  assert.deepEqual(secretValuesFrom({}), []);
});

test('stage log is capped, keeping the end where the failure is', async () => {
  const tempDir = tmp();
  await runStage('big', 'bash', ['-c', 'for i in $(seq 1 2000); do echo "line $i padding padding padding"; done; echo THE-END'], { tempDir, quiet: true, maxLogBytes: 2000 });
  const log = readStages(tempDir)[0].log;
  assert.ok(log.length < 3000, String(log.length));
  assert.match(log, /truncated/i);
  assert.match(log, /THE-END/);
});

test('a secret cut in half by the log cap is still redacted (redaction runs before the cut)', async () => {
  const tempDir = tmp();
  // raw log is "▶ cut\nSUPERSECRETVALUE1234END\n"; a cut to the last 14 characters lands inside the secret
  await runStage('cut', 'printf', ['SUPERSECRETVALUE1234END\n'], { tempDir, quiet: true, maxLogBytes: 14, redact: ['SUPERSECRETVALUE1234'] });
  const { log } = readStages(tempDir)[0];
  assert.doesNotMatch(log, /VALUE|1234/, log);
  assert.match(log, /\*\*\*END/);
});

test('parseStageArgs requires a command after --', () => {
  assert.deepEqual(parseStageArgs(['My stage', '--scan', '--', 'echo', 'hi']), { name: 'My stage', scan: true, okExit: [], findingsExit: undefined, hide: undefined, cmd: 'echo', args: ['hi'] });
  assert.throws(() => parseStageArgs(['My stage', 'echo']), /usage/i);
  assert.throws(() => parseStageArgs(['My stage', '--']), /usage/i);
});

test('health check rejects a malformed HEALTH_URL immediately instead of retrying for a minute', async () => {
  const logs = [];
  let fetched = false;
  assert.equal(await runHealth({ HEALTH_URL: 'staging.example.com/health' }, { log: (m) => logs.push(m), fetchImpl: async () => { fetched = true; return { ok: true }; }, sleep: async () => {} }), 1);
  assert.equal(fetched, false);
  assert.match(logs.join(), /HEALTH_URL.*valid/i);
});

test('--hide removes matching lines (e.g. TruffleHog "Raw result:" secrets) from the console output and the log', async () => {
  const { parseStageArgs } = await import('../templates/runtime/stage.mjs');
  assert.equal(parseStageArgs(['S', '--hide=^\\s*Raw result:', '--', 'echo']).hide, '^\\s*Raw result:');
  const tempDir = tmp();
  const out = [];
  const stdout = { write: (d) => (out.push(String(d)), true) };
  await runStage('trufflehog', 'bash', ['-c', 'echo "Found verified result"; echo "Raw result: AKIA-LIVE-SECRET-KEY"; printf "Raw res"; printf "ult: SPLIT-SECRET\\nFile: after\\n"; exit 1'], { tempDir, hide: '^\\s*Raw result:', stdout });
  const log = readStages(tempDir)[0].log;
  for (const text of [log, out.join('')]) {
    assert.equal(/LIVE-SECRET-KEY|SPLIT-SECRET/.test(text), false, text);
    assert.match(text, /Found verified result/);
    assert.match(text, /after/);
    assert.match(text, /\[line hidden\]/);
  }
});

import { checkConfig, runConfigCheck } from '../templates/runtime/config-check.mjs';

test('scanner stages: findings and tool failures both fail; only the allow-listed code means nothing to scan', async () => {
  const run = (code, extra = {}) => runStage('scan', 'bash', ['-c', `exit ${code}`], { tempDir: tmp(), scan: true, quiet: true, ...extra });
  for (const code of [1, 125, 126, 127]) assert.equal(await run(code), code);
  assert.equal(await run(0), 0);
  const tempDir = tmp();
  await runStage('scan', 'bash', ['-c', 'exit 125'], { tempDir, scan: true, quiet: true });
  assert.match(readStages(tempDir)[0].log, /tool failed|did not run/i);
  assert.deepEqual(parseStageArgs(['S', '--scan', '--ok-exit=128,3', '--', 'x']).okExit, [128, 3]);
  assert.equal(await run(128, { okExit: [128] }), 0);
});

test('--ok-exit lists exit codes that mean "nothing to scan" (OSV-Scanner exits 128 when there are no lockfiles)', async () => {
  const { parseStageArgs } = await import('../templates/runtime/stage.mjs');
  assert.deepEqual(parseStageArgs(['S', '--soft', '--ok-exit=128,3', '--', 'x']).okExit, [128, 3]);
  const r = (scanMode) => runStage('osv', 'bash', ['-c', 'exit 128'], { tempDir: tmp(), soft: true, scanMode, okExit: [128], quiet: true });
  assert.equal(await r('block'), 0);
  assert.equal(await r('warn'), 0);
});

test('the email request times out instead of hanging, and a stalled Resend only produces a warning', async () => {
  const hangs = (_u, init) => new Promise((_, rej) => init?.signal?.addEventListener('abort', () => rej(new Error('aborted'))));
  await assert.rejects(Promise.race([sendEmail({ apiKey: 'k', from: 'f', to: ['a@x.com'], subject: 's', html: 'h', fetchImpl: hangs, requestTimeoutMs: 20 }), new Promise((r) => setTimeout(() => r('HUNG'), 500))]), /timed out/i);
  const logs = [];
  const env = { RESEND_API_KEY: 'k', RESEND_TO_EMAILS: 'a@x.com', RESEND_FROM_EMAIL: 'f@x.com', JOB_STATUS: 'success' };
  assert.equal(await runNotify(env, { fetchImpl: hangs, requestTimeoutMs: 20, log: (m) => logs.push(m) }), 0);
  assert.match(logs.join(), /::warning::/);
});

test('an email for a failure before any dokstage stage says so instead of "unknown step"', () => {
  const e = buildEmail({ ...base, status: 'failure', failedStep: '', logTail: '' });
  assert.match(e.html, /before the first (dokstage )?stage/i);
  assert.doesNotMatch(e.html, /unknown step/i);
});

test('config check: names each missing value with a hint and warns about http://', () => {
  const ok = { STAGING_BRANCH: 'staging', HEALTH_URL: 'https://h', DOKPLOY_URL: 'https://d', DOKPLOY_API_KEY: 'k', DOKPLOY_APPLICATION_ID: 'a' };
  assert.deepEqual(checkConfig(ok), { errors: [], warnings: [] });
  const missing = checkConfig({});
  for (const n of ['STAGING_BRANCH', 'HEALTH_URL', 'DOKPLOY_URL', 'DOKPLOY_API_KEY', 'DOKPLOY_APPLICATION_ID']) assert.ok(missing.errors.some((e) => e.includes(n)), n);
  assert.ok(checkConfig({ ...ok, DOKPLOY_URL: 'http://d:3000' }).warnings.some((w) => /unencrypted|clear text/i.test(w)));
  const lines = [];
  assert.equal(runConfigCheck({}, (m) => lines.push(m)), 1);
  assert.ok(lines.some((l) => l.startsWith('::error::')));
});

test('lint-build keeps its Python venv out of the workspace when RUNNER_TEMP is unset', async () => {
  const { mkdirSync: mk, writeFileSync: wf, chmodSync: cm } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const { makeRepo } = await import('./helpers.js');
  const dir = makeRepo({ 'requirements.txt': 'x\n' });
  mk(join(dir, '.stubs'));
  wf(join(dir, '.stubs/python3'), `#!/bin/sh\necho "python3 $*" >> "${dir}/calls.log"\nexit 1\n`);
  cm(join(dir, '.stubs/python3'), 0o755);
  const script = fileURLToPath(new URL('../templates/runtime/lint-build.sh', import.meta.url));
  spawnSync('bash', [script], { cwd: dir, env: { PATH: `${dir}/.stubs:${process.env.PATH}`, RUFF_VERSION: '1', OXLINT_VERSION: '1' } });
  const calls = readFileSync(join(dir, 'calls.log'), 'utf8');
  assert.match(calls, /python3 -m venv /);
  assert.equal(calls.includes(`venv ${dir}`), false, calls);
  assert.doesNotMatch(calls, /venv \.\//);
});

test('stage logs also scrub well-known secret env vars (API keys, tokens), not only the step secrets', async () => {
  const { secretValuesFrom } = await import('../templates/runtime/stage.mjs');
  const vals = secretValuesFrom({ DOKPLOY_API_KEY: 'dokploy-key-value-1', RESEND_API_KEY: 'resend-key-value-2', SOME_TOKEN: 'tok-value-12345', PATH: '/usr/bin', SCAN_MODE: 'block', SHORT_SECRET: 'abc' });
  for (const v of ['dokploy-key-value-1', 'resend-key-value-2', 'tok-value-12345']) assert.ok(vals.includes(v), v);
  for (const v of ['/usr/bin', 'block', 'abc']) assert.equal(vals.includes(v), false, v);
});

test('the health check reports why it failed (last HTTP status or network error) and releases response bodies', async () => {
  const logs = [];
  let cancelled = 0;
  const res503 = async () => ({ ok: false, status: 503, body: { cancel: async () => { cancelled++; } } });
  assert.equal(await runHealth({ HEALTH_URL: 'https://x.example/h' }, { log: (m) => logs.push(m), fetchImpl: res503, attempts: 2, sleep: async () => {}, intervalMs: 1 }), 1);
  assert.match(logs.join('\n'), /503/);
  assert.equal(cancelled, 2);
  const logs2 = [];
  await runHealth({ HEALTH_URL: 'https://x.example/h' }, { log: (m) => logs2.push(m), fetchImpl: async () => { throw new Error('ECONNREFUSED'); }, attempts: 1, sleep: async () => {} });
  assert.match(logs2.join('\n'), /ECONNREFUSED/);
});

test('config check also validates the URLs up front, before any scanner runs', () => {
  const ok = { STAGING_BRANCH: 's', HEALTH_URL: 'https://h', DOKPLOY_URL: 'https://d', DOKPLOY_API_KEY: 'k', DOKPLOY_APPLICATION_ID: 'a' };
  assert.ok(checkConfig({ ...ok, HEALTH_URL: 'staging.example.com/health' }).errors.some((e) => /HEALTH_URL/.test(e) && /http/.test(e)));
  assert.ok(checkConfig({ ...ok, DOKPLOY_URL: 'dokploy.example.com' }).errors.some((e) => /DOKPLOY_URL/.test(e) && /http/.test(e)));
  assert.ok(checkConfig({ ...ok, DOKPLOY_URL: 'HTTP://d:3000' }).warnings.length === 1);
});

test('--findings-exit: a Trivy crash (exit 1) is reported as a tool failure, its findings (exit 3) are not', async () => {
  assert.deepEqual(parseStageArgs(['S', '--scan', '--findings-exit=3', '--', 'x']).findingsExit, [3]);
  for (const [code, crashed] of [[3, false], [1, true]]) {
    const tempDir = tmp();
    assert.equal(await runStage('trivy', 'bash', ['-c', `exit ${code}`], { tempDir, scan: true, findingsExit: 3, quiet: true }), code);
    assert.equal(/failed to run/.test(readStages(tempDir)[0].log), crashed);
  }
});

test('--findings-exit takes a list: zizmor findings (11-14) are results, its exit 1 is a tool failure', async () => {
  assert.deepEqual(parseStageArgs(['S', '--scan', '--findings-exit=11,12,13,14', '--', 'x']).findingsExit, [11, 12, 13, 14]);
  for (const [code, crashed] of [[11, false], [14, false], [1, true], [2, true]]) {
    const tempDir = tmp();
    assert.equal(await runStage('zizmor', 'bash', ['-c', `exit ${code}`], { tempDir, scan: true, findingsExit: [11, 12, 13, 14], quiet: true }), code);
    assert.equal(/failed to run/.test(readStages(tempDir)[0].log), crashed, `exit ${code}`);
  }
});

test('config check warns when several apps deploying one after another could outlast the 60-minute job', () => {
  const apps = (n) => JSON.stringify(Array.from({ length: n }, (_, i) => ({ name: `a${i}`, id: `${i}`, dir: `a${i}` })));
  const env = { STAGING_BRANCH: 's', DOKPLOY_URL: 'https://d', DOKPLOY_API_KEY: 'k' };
  const warn = (e) => checkConfig({ ...env, ...e }).warnings.filter((w) => /60/.test(w));
  assert.deepEqual(warn({ DOKPLOY_APPS: apps(2) }), []);
  assert.match(warn({ DOKPLOY_APPS: apps(3) })[0], /up to 45 minutes/);
  assert.match(warn({ DOKPLOY_APPS: apps(2), DEPLOY_TIMEOUT_MINUTES: '30' })[0], /up to 60 minutes.*DEPLOY_TIMEOUT_MINUTES lower or split/);
  assert.deepEqual(warn({ DOKPLOY_APPS: apps(5), DEPLOY_TIMEOUT_MINUTES: '5' }), []);
  assert.deepEqual(checkConfig({ ...env, DOKPLOY_APPS: apps(5), DEPLOY_TIMEOUT_MINUTES: 'soon' }), { errors: ['DEPLOY_TIMEOUT_MINUTES must be a positive number of minutes (got "soon")'], warnings: [] });
  for (const bad of ['20m', '0', '-5']) assert.match(checkConfig({ ...env, DOKPLOY_APPS: apps(1), DEPLOY_TIMEOUT_MINUTES: bad }).errors.join(), /DEPLOY_TIMEOUT_MINUTES must be a positive number/, bad);
});

test('config check warns when one app\'s DEPLOY_TIMEOUT_MINUTES could outlast the 60-minute job', () => {
  const env = { STAGING_BRANCH: 's', DOKPLOY_URL: 'https://d', DOKPLOY_API_KEY: 'k', DOKPLOY_APPLICATION_ID: 'a', HEALTH_URL: 'https://h' };
  const warn = (e) => checkConfig({ ...env, ...e }).warnings.filter((w) => /60/.test(w));
  assert.deepEqual(warn({}), []);
  assert.deepEqual(warn({ DEPLOY_TIMEOUT_MINUTES: '30' }), []);
  const [w] = warn({ DEPLOY_TIMEOUT_MINUTES: '90' });
  assert.match(w, /up to 90 minutes.*DEPLOY_TIMEOUT_MINUTES lower/);
  assert.doesNotMatch(w, /one after another/);
});

test('a stage records that it is running while it runs, so a cancelled job can name it', async () => {
  const tempDir = tmp();
  await runStage('deploy', 'bash', ['-c', 'cat "$0/running-stage.txt"', tempDir], { tempDir, quiet: true });
  assert.equal(existsSync(join(tempDir, 'running-stage.txt')), false);
  assert.match(readStages(tempDir)[0].log, /deploy/);
});

test('a stage stopped by a forwarded SIGTERM is recorded as cancelled and stays named in running-stage.txt', async () => {
  const tempDir = tmp();
  const before = process.listeners('SIGTERM');
  const done = runStage('deploy', 'sleep', ['30'], { tempDir, quiet: true });
  // call runStage's own forwarder directly: process.emit would also reach the test runner's handlers
  const forward = process.listeners('SIGTERM').filter((h) => !before.includes(h));
  assert.equal(forward.length, 1);
  forward[0]();
  assert.notEqual(await done, 0);
  assert.equal(readStages(tempDir)[0].status, 'cancelled');
  assert.match(readFileSync(join(tempDir, 'running-stage.txt'), 'utf8'), /^deploy\n/);
});

test('an email for a job cancelled or timed out mid-stage names that stage', async () => {
  const { mkdirSync: mk, writeFileSync: wf } = await import('node:fs');
  const dir = tmp();
  mk(join(dir, 'dokstage'));
  wf(join(dir, 'dokstage/running-stage.txt'), 'Dokploy deploy');
  let body;
  const fetchImpl = async (_u, init) => { body = JSON.parse(init.body); return { ok: true, status: 200, text: async () => '{}' }; };
  await runNotify({ RESEND_API_KEY: 'k', RESEND_TO_EMAILS: 'a@x.com', RESEND_FROM_EMAIL: 'f@x.com', JOB_STATUS: 'cancelled', RUNNER_TEMP: dir }, { fetchImpl, log: () => {} });
  assert.match(body.html, /Dokploy deploy/);
  assert.match(body.html, /cancelled or timed out/i);
});

test('config check never echoes the secret DOKPLOY_URL (it ends up in the emailed log)', () => {
  const ok = { STAGING_BRANCH: 's', HEALTH_URL: 'https://h', DOKPLOY_API_KEY: 'k', DOKPLOY_APPLICATION_ID: 'a' };
  const errs = checkConfig({ ...ok, DOKPLOY_URL: 'admin:hunter2@dokploy.internal:3000' }).errors.join('\n');
  assert.match(errs, /DOKPLOY_URL/);
  assert.equal(errs.includes('hunter2'), false);
});

test('a runtime script run through a symlinked path (e.g. a symlinked RUNNER_TEMP) still runs, it is not a silent exit 0', async () => {
  const { cpSync, symlinkSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const dir = tmp();
  cpSync(fileURLToPath(new URL('../templates/runtime', import.meta.url)), join(dir, 'real'), { recursive: true });
  symlinkSync(join(dir, 'real'), join(dir, 'link'));
  const r = spawnSync(process.execPath, [join(dir, 'link/stage.mjs'), 'X', '--', 'false'], { encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: dir } });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /▶ X/);
});

test('--hide keeps hiding a multi-line Raw result (a private key) to its END line, then shows the next field', async () => {
  const tempDir = tmp();
  const out = [];
  const stdout = { write: (d) => (out.push(String(d)), true) };
  const key = 'Raw result: -----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAAKEYBODY1\nKEYBODY2xyz\n-----END OPENSSH PRIVATE KEY-----\nFile: x\n';
  const single = 'Raw result: ONE-LINE-SECRET\n\nnormal text after\n';
  await runStage('trufflehog', 'printf', ['%s', key + single], { tempDir, hide: '^\\s*Raw result:', stdout });
  for (const text of [readStages(tempDir)[0].log, out.join('')]) {
    assert.doesNotMatch(text, /KEYBODY|END OPENSSH|ONE-LINE-SECRET/, text);
    assert.match(text, /File: x/);
    assert.match(text, /normal text after/);
  }
  // a block that never reaches its END line stops being hidden at the next field, not at the end of the log
  const cut = tmp();
  await runStage('trufflehog', 'printf', ['%s', 'Raw result: -----BEGIN RSA PRIVATE KEY-----\nCUTBODY\nFile: y\n'], { tempDir: cut, hide: '^\\s*Raw result:', quiet: true });
  assert.doesNotMatch(readStages(cut)[0].log, /CUTBODY/);
  assert.match(readStages(cut)[0].log, /File: y/);
});

test('a step that leaves a process in the background (npm start &) finishes when its command exits, not at the job timeout', async () => {
  const { spawnSync } = await import('node:child_process');
  const marker = `dokstage-bg-${process.pid}-${Date.now()}`;
  const tempDir = tmp();
  const started = Date.now();
  try {
    // exec -a names the sleep after the marker, so only this test's process is killed below
    const code = await runStage('bg', 'bash', ['-c', `(exec -a ${marker} sleep 30) & echo started; exit 0`], { tempDir, quiet: true, exitGraceMs: 200 });
    assert.equal(code, 0);
    assert.ok(Date.now() - started < 10_000, `took ${Date.now() - started}ms`);
    assert.match(readStages(tempDir)[0].log, /started[\s\S]*background process/);
  } finally {
    spawnSync('pkill', ['-f', marker]);
  }
});
