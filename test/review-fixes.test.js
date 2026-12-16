import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { runNotify } from '../templates/runtime/notify.mjs';
import { runWaitDeploy } from '../templates/runtime/wait-deploy.mjs';
import { createClient } from '../templates/runtime/dokploy.mjs';
import { checkHealth } from '../templates/runtime/health-check.mjs';
import { createPrompter } from '../src/lib/prompt.js';

test('a failed email send is a warning, not a failed pipeline', async () => {
  const logs = [];
  const env = { RESEND_API_KEY: 'k', RESEND_TO_EMAILS: 'a@x.com', RESEND_FROM_EMAIL: 'f@x.com', JOB_STATUS: 'success' };
  const fetchImpl = async () => ({ ok: false, status: 500, text: async () => 'down' });
  assert.equal(await runNotify(env, { fetchImpl, log: (m) => logs.push(m) }), 0);
  assert.match(logs.join('\n'), /::warning::.*down/);
});

test('secret prompts never echo what is typed; normal prompts do', async () => {
  const run = async (opts, typed) => {
    const input = new PassThrough();
    const output = new PassThrough();
    let seen = '';
    output.on('data', (d) => (seen += d));
    const p = createPrompter({ input, output, terminal: true })('Question', opts);
    input.write(`${typed}\n`);
    const answer = await p;
    return { answer, seen };
  };
  const secret = await run({ secret: true }, 'sekrit-value');
  assert.equal(secret.answer, 'sekrit-value');
  assert.match(secret.seen, /Question/);
  assert.equal(secret.seen.includes('sekrit-value'), false);
  const plain = await run({}, 'visible-value');
  assert.equal(plain.answer, 'visible-value');
  assert.equal(plain.seen.includes('visible-value'), true);
});

test('an invalid DEPLOY_TIMEOUT_MINUTES fails before any deploy is triggered, naming the variable', async () => {
  for (const bad of ['30m', 'ten', '0', '-5']) {
    const logs = [];
    let deployed = false;
    const client = { listDeployments: async () => [], deploy: async () => { deployed = true; } };
    const rc = await runWaitDeploy({ DOKPLOY_APPLICATION_ID: 'a', DEPLOY_TIMEOUT_MINUTES: bad }, client, { log: (m) => logs.push(m), sleep: async () => {} });
    assert.equal(rc, 1, bad);
    assert.match(logs.join(), /DEPLOY_TIMEOUT_MINUTES/);
    assert.equal(deployed, false, bad);
  }
});

// Truly hangs unless the caller passes an AbortSignal that fires.
const hangs = (_url, init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
const within = (ms, p) => Promise.race([p, new Promise((r) => setTimeout(() => r('HUNG'), ms))]);

test('Dokploy requests time out instead of hanging forever', async () => {
  const client = createClient({ baseUrl: 'https://d', apiKey: 'k', fetchImpl: hangs, requestTimeoutMs: 20 });
  await assert.rejects(within(500, client.listApps()), (e) => e?.name === 'DokployError' && /timed out/.test(e.message));
});

test('a hanging health endpoint counts as a failed attempt, not a hang', async () => {
  assert.equal(await within(500, checkHealth({ url: 'http://x', fetchImpl: hangs, attempts: 2, intervalMs: 1, requestTimeoutMs: 20, sleep: async () => {} })), false);
});

test('a secret prompt never prints its default (e.g. a key taken from the environment)', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let seen = '';
  output.on('data', (d) => (seen += d));
  const p = createPrompter({ input, output, terminal: true })('Key', { secret: true, default: 'env-key-value' });
  input.write('\n');
  assert.equal(await p, 'env-key-value');
  assert.equal(seen.includes('env-key-value'), false);
});

test('piped input: several answers written at once are all read, in order (one readline for the whole session)', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const ask = createPrompter({ input, output, terminal: false });
  input.write('one\ntwo\nthree\n');
  const within = (p) => Promise.race([p, new Promise((r) => setTimeout(() => r('HUNG'), 500))]);
  assert.equal(await within(ask('Q1')), 'one');
  assert.equal(await within(ask('Q2')), 'two');
  assert.equal(await within(ask('Q3')), 'three');
});

test('when input ends, a prompt returns its default instead of hanging forever', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const ask = createPrompter({ input, output, terminal: false });
  input.end();
  const r = await Promise.race([ask('Q', { default: 'fallback' }), new Promise((res) => setTimeout(() => res('HUNG'), 500))]);
  assert.equal(r, 'fallback');
});

test('Ctrl+C (or closing the terminal input) at a prompt aborts instead of answering every remaining question with its default', async () => {
  for (const how of ['ctrl-c', 'eof']) {
    const input = new PassThrough();
    const output = new PassThrough();
    let aborted = 0;
    const ask = createPrompter({ input, output, terminal: true, onAbort: () => { aborted++; } });
    const answer = ask('Q', { default: 'fallback' });
    if (how === 'ctrl-c') input.write('\x03'); else input.end();
    const r = await Promise.race([answer, new Promise((res) => setTimeout(() => res('PENDING'), 300))]);
    assert.equal(aborted, 1, `${how}: onAbort must run once`);
    assert.notEqual(r, 'fallback', `${how}: must not fall back to the default`);
  }
});

test('piped (non-terminal) input that ends still answers with defaults, so scripts keep working', async () => {
  const input = new PassThrough();
  const ask = createPrompter({ input, output: new PassThrough(), terminal: false, onAbort: () => assert.fail('must not abort') });
  input.end();
  assert.equal(await Promise.race([ask('Q', { default: 'd' }), new Promise((r) => setTimeout(() => r('HUNG'), 300))]), 'd');
});

// ---- review round: findings from the working-tree review ----
import { phaseFor } from '../src/lib/steps.js';
import { isGithubHostedLabel } from '../src/lib/github.js';
import { detectTestCommand } from '../src/lib/detect.js';
import { secretValuesFrom } from '../templates/runtime/stage.mjs';
import { makeRepo } from './helpers.js';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

test('the prompter is interactive when STDIN is a terminal, not when stdout is', async () => {
  // piped answers while stdout is a terminal: end of input answers with defaults, it must not kill the command
  const piped = new PassThrough();
  const tty = new PassThrough();
  tty.isTTY = true;
  let aborted = 0;
  const ask = createPrompter({ input: piped, output: tty, onAbort: () => aborted++ });
  piped.end('x\n');
  assert.equal(await ask('First'), 'x');
  assert.equal(await ask('Second', { default: 'd' }), 'd');
  assert.equal(aborted, 0);
  // a real terminal on stdin (stdout redirected): leaving counts as an abort and secrets stay hidden
  const keyboard = new PassThrough();
  keyboard.isTTY = true;
  const out = new PassThrough();
  let out2 = '';
  out.on('data', (d) => (out2 += d));
  let aborted2 = 0;
  const ask2 = createPrompter({ input: keyboard, output: out, onAbort: () => aborted2++ });
  const p = ask2('Key', { secret: true });
  keyboard.write('topsecret\n');
  assert.equal(await p, 'topsecret');
  assert.equal(out2.includes('topsecret'), false, 'secret echoed');
  keyboard.end();
  await new Promise((r) => setImmediate(r));
  assert.equal(aborted2, 1);
});

test('a step named like an inherited object property is an ordinary step (phase test)', () => {
  for (const n of ['constructor', 'toString', 'valueOf', 'hasOwnProperty']) assert.equal(phaseFor(n), 'test', n);
});

test('newer GitHub-hosted labels are recognised (ubuntu-slim) without loosening the typo check', () => {
  assert.equal(isGithubHostedLabel('ubuntu-slim'), true);
  for (const l of ['ubuntu-slim-arm', 'ubuntu-slimmer', 'slim']) assert.equal(isGithubHostedLabel(l), false, l);
});

test('a tests/ folder alone does not make a Node project a pytest project', () => {
  assert.equal(detectTestCommand(makeRepo({ 'package.json': '{}', 'tests/a.test.js': '' })), null);
  assert.equal(detectTestCommand(makeRepo({ 'tests/test_a.py': '' })), 'pytest');
  assert.equal(detectTestCommand(makeRepo({ 'package.json': '{}', 'conftest.py': '' })), 'pytest');
});

test('the Dokploy URL (a repository secret) is scrubbed from the emailed log', () => {
  assert.deepEqual(secretValuesFrom({ DOKPLOY_URL: 'https://dokploy.internal.example' }), ['https://dokploy.internal.example']);
  assert.deepEqual(secretValuesFrom({ HEALTH_URL: 'https://staging.example.com' }), []);
  assert.deepEqual(secretValuesFrom({ DOKPLOY_APPLICATION_ID: 'app-id-123456' }), ['app-id-123456'], 'the application ID is a secret in single-app mode');
});

test('gitleaks-config runs inside a named stage, so a crash is reported as that stage', () => {
  const wf = readFileSync(new URL('../templates/workflow/dokstage-staging.yml', import.meta.url), 'utf8');
  assert.equal(/^\s*node "\$RUNNER_TEMP\/dokstage-runtime\/gitleaks-config\.mjs"/m.test(wf), false, 'gitleaks-config.mjs runs bare, outside stage.mjs');
  assert.match(wf, /stage\.mjs" "Secrets scan \(Gitleaks\)" -- node "\$RUNNER_TEMP\/dokstage-runtime\/gitleaks-config\.mjs"/);
});

test('release guard (the real shell line from release.yml): a commit on main passes, one that is not on main stops the release', { skip: spawnSync('bash', ['-c', 'true']).status === 0 ? false : 'bash is not available' }, async () => {
  const wf = readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8');
  const line = wf.split('\n').find((l) => l.includes('merge-base --is-ancestor')).trim();
  assert.ok(line.includes('"$RELEASE_SHA" origin/main'), 'the guard must compare the release commit with origin/main');
  const dir = makeRepo({ 'a.txt': 'a' });
  const git = (...a) => spawnSync('git', a, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
  git('init', '-q'); git('symbolic-ref', 'HEAD', 'refs/heads/main'); git('add', '.'); git('commit', '-q', '-m', 'one');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const onMain = git('rev-parse', 'HEAD').stdout.trim();
  git('checkout', '-q', '-b', 'topic'); git('commit', '-q', '--allow-empty', '-m', 'two');
  const offMain = git('rev-parse', 'HEAD').stdout.trim();
  const run = (sha) => spawnSync('bash', ['-c', line], { cwd: dir, encoding: 'utf8', env: { ...process.env, RELEASE_SHA: sha } });
  assert.equal(run(onMain).status, 0, 'a commit on main must pass');
  const bad = run(offMain);
  assert.equal(bad.status, 1, 'a commit that is not on main must stop the release');
  assert.match(bad.stdout, /not on main/);
});

// ---- review round 2: findings from two further code reviews, checked against the current code ----
import { main, parseArgs, checkArity } from '../src/cli.js';
import { parseStepYaml } from '../templates/runtime/mini-yaml.mjs';
import { installFiles, buildBundle } from '../src/lib/templates.js';
import { defaultExec } from '../src/lib/exec.js';
import { createGh } from '../src/lib/github.js';
import { readdirSync, readFileSync as readF, existsSync as exists } from 'node:fs';
import { join } from 'node:path';

const cliIo = () => { const o = { out: '', err: '' }; return { o, out: (s) => (o.out += s), err: (s) => (o.err += s) }; };

test('a flag named __proto__ is an unknown flag, not silently ignored (so init cannot run)', async () => {
  assert.ok(Object.keys(parseArgs(['steps', '--__proto__']).flags).includes('__proto__'));
  const io = cliIo();
  assert.equal(await main(['steps', '--__proto__'], io), 2);
  assert.match(io.o.err, /Unknown flag/);
});

test('extra positional arguments are rejected (exit 2) so `dokstage init staging` never runs a real init', async () => {
  for (const [cmd, args] of [['init', ['staging']], ['steps', ['x']], ['doctor', ['x']], ['upgrade', ['x']], ['add', ['test', 'x']], ['dokploy', ['apps', 'x']], ['dokploy', ['find', 'a', 'b']], ['dokploy', ['id', 'p', 'a', 'e', 'z']]]) {
    assert.match(checkArity(cmd, args) ?? '', /unexpected argument/i, `${cmd} ${args.join(' ')}`);
  }
  for (const [cmd, args] of [['init', []], ['add', ['test']], ['dokploy', ['apps']], ['dokploy', ['find', 'x']], ['dokploy', ['id', 'p', 'a']], ['dokploy', ['id', 'p', 'a', 'env']]]) {
    assert.equal(checkArity(cmd, args), null, `${cmd} ${args.join(' ')}`);
  }
  const io = cliIo();
  assert.equal(await main(['init', 'staging'], io), 2);
  assert.match(io.o.err, /unexpected argument/i);
});

test('add, steps and upgrade refuse to run from a subfolder (they would use a different .dokstage than the pipeline)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { default: add } = await import('../src/commands/add.js');
  const { default: steps } = await import('../src/commands/steps.js');
  const { default: upgrade } = await import('../src/commands/upgrade.js');
  const dir = makeRepo({ 'pkg/a.txt': 'a' });
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const sub = join(dir, 'pkg');
  for (const [name, cmd, positional] of [['add', add, ['test']], ['steps', steps, []], ['upgrade', upgrade, []]]) {
    const io = cliIo();
    assert.equal(await cmd({ positional, flags: {}, cwd: sub, env: {}, io, deps: {} }), 1, name);
    assert.match(io.o.err, /repository root/, name);
    assert.equal(exists(join(sub, '.dokstage')), false, `${name} wrote into the subfolder`);
  }
});

test('a step-file key that exists on Object.prototype is not reported as a duplicate', () => {
  const r = parseStepYaml('constructor: x\nphase: test\nrun: |\n  echo hi\n', 'a.yml');
  assert.equal(Object.hasOwn(r, 'constructor'), true);
});

test('init points self-hosted runner setup at the runner guide, not the settings reference', () => {
  const src = readF(new URL('../src/commands/init.js', import.meta.url), 'utf8');
  assert.match(src, /self-hosted runner\? follow Docs\/RUNNER\.md/);
});

test('files are written with LF line endings even if a Windows checkout turned the templates into CRLF', () => {
  const dir = makeRepo();
  installFiles({ targetDir: dir, files: [{ dest: '.dokstage/x.sh', content: 'set -e\r\necho hi\r\n' }], force: true });
  assert.equal(readF(join(dir, '.dokstage/x.sh'), 'utf8'), 'set -e\necho hi\n');
  assert.ok(exists(new URL('../.gitattributes', import.meta.url)), '.gitattributes must force LF for bin/ and templates/');
  assert.match(readF(new URL('../.gitattributes', import.meta.url), 'utf8'), /templates\/\*\* text eol=lf/);
});

test('the bundle that init installs contains every runtime script and the workflow (no file can be forgotten)', () => {
  const dests = new Set(buildBundle().map((f) => f.dest));
  for (const f of readdirSync(new URL('../templates/runtime/', import.meta.url))) assert.ok(dests.has(`.dokstage/${f}`), `.dokstage/${f} missing from the bundle`);
  assert.ok(dests.has('.github/workflows/dokstage-staging.yml'));
});

test('a command that cannot start reports why (ENOENT), not an empty reason', () => {
  const r = defaultExec('dokstage-no-such-command-xyz', []);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /ENOENT|not found/i);
});

test('offline errors from gh in Go/DNS wording are a network problem, not "not logged in"', () => {
  for (const msg of ['dial tcp: lookup api.github.com: no such host', 'connection refused', 'temporary failure in name resolution', 'network is unreachable']) {
    const exec = (cmd, args) => (cmd === 'gh' && args[0] === 'auth' ? { status: 1, stdout: '', stderr: msg } : { status: 0, stdout: '', stderr: '' });
    assert.throws(() => createGh({ exec }).assertReady('/tmp'), /Could not reach GitHub/, msg);
  }
});

test('a Dokploy network error says which one (ENOTFOUND, ECONNREFUSED...), not just "fetch failed"', async () => {
  const fetchImpl = async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) }); };
  const client = createClient({ baseUrl: 'https://d.example.com', apiKey: 'k', fetchImpl });
  await assert.rejects(() => client.listApps(), /ENOTFOUND/);
});

test('Notify does not crash a finished job when checkout or Node setup never ran', () => {
  const wf = readFileSync(new URL('../templates/workflow/dokstage-staging.yml', import.meta.url), 'utf8');
  const notify = wf.slice(wf.indexOf('- name: Notify'));
  assert.match(notify, /command -v node/);
  assert.match(notify, /\[ -f "\$RUNNER_TEMP\/dokstage-runtime\/notify\.mjs" \]/);
  assert.match(notify, /::warning::/);
});

test('every #anchor in a README or Docs link points at a real heading', () => {
  const slug = (h) => h.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-');
  const files = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', ...readdirSync(new URL('../Docs/', import.meta.url)).map((f) => `Docs/${f}`)];
  const bad = [];
  for (const f of files) {
    const text = readF(new URL(`../${f}`, import.meta.url), 'utf8');
    for (const m of text.matchAll(/\]\((?!https?:|mailto:)([^)#\s]*)#([^)\s]+)\)/g)) {
      const target = m[1] ? join(f, '..', m[1]) : f;
      const body = exists(new URL(`../${target}`, import.meta.url)) ? readF(new URL(`../${target}`, import.meta.url), 'utf8') : null;
      const slugs = new Set([...(body ?? '').matchAll(/^#{1,6} (.+)$/gm)].map((x) => slug(x[1])));
      if (body === null || !slugs.has(m[2])) bad.push(`${f} -> ${m[1]}#${m[2]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('checkArity ignores inherited names: `dokploy constructor` is an unknown sub-command, not an argument error', () => {
  for (const sub of ['constructor', '__proto__', 'toString']) assert.equal(checkArity('dokploy', [sub]), null, sub);
  assert.equal(checkArity('constructor', ['x']), null);
  assert.match(checkArity('dokploy', ['find', 'my', 'app']), /put it in quotes/);
});

// ---- review round 3 ----

test('Dokploy client does not follow redirects (the API key must not be replayed, and a POST must not become a GET)', async () => {
  let init;
  const fetchImpl = async (_url, i) => { init = i; return { ok: false, status: 301, headers: { get: () => 'https://other.example/' }, text: async () => '' }; };
  const c = createClient({ baseUrl: 'http://dok.example', apiKey: 'K', fetchImpl });
  assert.equal(init, undefined);
  await assert.rejects(() => c.listApps(), /redirect.*https:\/\/ address.*DOKPLOY_URL/is);
  assert.equal(init.redirect, 'manual');
});

test('a redirect error names only the scheme, never the address (the Dokploy host is a secret that would reach logs and emails)', async () => {
  const fail = (location) => async () => ({ ok: false, status: 302, headers: { get: () => location }, text: async () => '' });
  const err = await createClient({ baseUrl: 'http://dok.example', apiKey: 'K', fetchImpl: fail('https://secret-host.example/api') }).listApps().catch((e) => e);
  assert.match(err.message, /https:\/\/ address/);
  assert.doesNotMatch(err.message, /secret-host/);
  const none = await createClient({ baseUrl: 'http://dok.example', apiKey: 'K', fetchImpl: fail(null) }).listApps().catch((e) => e);
  assert.match(none.message, /redirects to another address/);
});
