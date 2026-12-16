import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo } from './helpers.js';
import { createGh } from '../src/lib/github.js';
import { buildBundle, installFiles } from '../src/lib/templates.js';
import upgrade, { CLI_VERSION, compareVersions } from '../src/commands/upgrade.js';
import doctor from '../src/commands/doctor.js';

const WF = '.github/workflows/dokstage-staging.yml';
const installed = (extra = {}) => {
  const cwd = makeRepo(extra);
  installFiles({ targetDir: cwd, files: buildBundle(), force: true });
  return cwd;
};
const mkctx = (cwd, extra = {}) => {
  const o = { out: '', err: '' };
  return { o, c: { positional: [], flags: {}, cwd, env: {}, io: { out: (s) => (o.out += s), err: (s) => (o.err += s) }, deps: {}, ...extra } };
};

test('upgrade without .dokstage/VERSION exits 1 and says to run init first', async () => {
  const { o, c } = mkctx(makeRepo());
  assert.equal(await upgrade(c), 1);
  assert.match(o.err, /init/);
});

test('upgrade replaces an edited workflow and leaves user step files byte-for-byte', async () => {
  const stepText = 'name: mine\nphase: test\nrun: |\n  echo "keep é"\n';
  const cwd = installed({ '.dokstage/steps/mine.yml': stepText });
  writeFileSync(join(cwd, WF), 'edited');
  const { c } = mkctx(cwd);
  assert.equal(await upgrade(c), 0);
  assert.notEqual(readFileSync(join(cwd, WF), 'utf8'), 'edited');
  assert.equal(readFileSync(join(cwd, '.dokstage/steps/mine.yml'), 'utf8'), stepText);
});

test('compareVersions orders dotted numbers and gives null for anything else', () => {
  assert.ok(compareVersions('0.10.0', '0.9.1') > 0);
  assert.ok(compareVersions('0.3', '0.3.1') < 0);
  assert.equal(compareVersions('1.2.0\n', '1.2'), 0);
  assert.equal(compareVersions('1.0.0-beta', '0.3.0'), null);
});

test('upgrade refuses to downgrade files from a newer dokstage unless --force', async () => {
  const cwd = installed();
  writeFileSync(join(cwd, '.dokstage/VERSION'), '99.0.0\n');
  writeFileSync(join(cwd, WF), 'edited');
  const a = mkctx(cwd);
  assert.equal(await upgrade(a.c), 1);
  assert.match(a.o.err, new RegExp(`dokstage 99\\.0\\.0.*this CLI is ${CLI_VERSION.replace(/\./g, '\\.')}.*npx dokstage@latest upgrade.*--force`));
  assert.equal(readFileSync(join(cwd, WF), 'utf8'), 'edited');
  const b = mkctx(cwd, { flags: { force: true } });
  assert.equal(await upgrade(b.c), 0, b.o.err);
  assert.equal(readFileSync(join(cwd, '.dokstage/VERSION'), 'utf8').trim(), CLI_VERSION);
});

test('upgrade notes runtime files dokstage no longer ships, and keeps them', async () => {
  const cwd = installed({ '.dokstage/old-helper.mjs': 'x', '.dokstage/steps/t.yml': 'phase: test\nrun: |\n  echo ok\n' });
  const { o, c } = mkctx(cwd);
  assert.equal(await upgrade(c), 0);
  assert.match(o.out, /note: dokstage no longer uses \.dokstage\/old-helper\.mjs; delete it unless you added it yourself/);
  assert.doesNotMatch(o.out, /no longer uses \.dokstage\/(VERSION|steps)/);
  assert.ok(existsSync(join(cwd, '.dokstage/old-helper.mjs')));
});

test('createGh list helpers parse names and values', () => {
  const exec = (cmd, args) => ({ status: 0, stderr: '', stdout: args[0] === 'variable' && args[1] === 'get' ? 'staging\n' : args.join(' ').includes('secrets') ? 'A\nB\n' : 'V\n' });
  const gh = createGh({ exec });
  assert.deepEqual([...new Set(gh.listSecrets('o/r'))], ['A', 'B']);
  assert.deepEqual([...new Set(gh.listVariables('o/r'))], ['V']);
  assert.equal(gh.getVariable('o/r', 'STAGING_RUNNER'), 'staging');
});

const SECRETS = ['DOKPLOY_URL', 'DOKPLOY_API_KEY', 'DOKPLOY_APPLICATION_ID'];
const VARS = ['STAGING_BRANCH', 'HEALTH_URL'];
const fakeGh = ({ secrets = SECRETS, vars = VARS, runner = 'ubuntu-latest', runners = [] } = {}) => ({
  assertReady: () => ({ repo: 'o/r' }),
  listSecrets: () => secrets,
  listVariables: () => (runner === 'ubuntu-latest' ? vars : [...vars, 'STAGING_RUNNER']),
  getVariable: () => runner,
  listRunners: () => runners,
});
const doctorCtx = (cwd, gh, env = {}) => mkctx(cwd, { env, deps: { gh, exec: () => ({ status: 0 }), createClient: () => ({ listApps: async () => [{ applicationId: 'APP-1' }] }) } });

test('doctor reports a missing DOKPLOY_API_KEY secret by name and exits 1', async () => {
  const { o, c } = doctorCtx(installed(), fakeGh({ secrets: ['DOKPLOY_URL', 'DOKPLOY_APPLICATION_ID'] }));
  assert.equal(await doctor(c), 1);
  assert.match(o.out, /FAIL.*DOKPLOY_API_KEY/);
});

test('doctor reports a malformed step file with file:line', async () => {
  const cwd = installed({ '.dokstage/steps/bad.yml': 'phase: nope\nrun: |\n  x\n' });
  const { o, c } = doctorCtx(cwd, fakeGh());
  assert.equal(await doctor(c), 1);
  assert.match(o.out, /bad\.yml:1/);
});

test('doctor reports a self-hosted runner that is offline', async () => {
  const gh = fakeGh({ runner: 'staging', runners: [{ name: 'r1', status: 'offline', labels: ['self-hosted', 'staging'] }] });
  const { o, c } = doctorCtx(installed(), gh);
  assert.equal(await doctor(c), 1);
  assert.match(o.out, /FAIL.*runner/i);
});

test('doctor exits 0 when everything is healthy', async () => {
  const gh = fakeGh({ runner: 'staging', runners: [{ name: 'r1', status: 'online', labels: ['self-hosted', 'staging'] }] });
  const env = { DOKPLOY_URL: 'https://d', DOKPLOY_API_KEY: 'k', DOKPLOY_APPLICATION_ID: 'APP-1' };
  const { o, c } = doctorCtx(installed({ '.dokstage/steps/t.yml': 'phase: test\nrun: |\n  echo ok\n' }), gh, env);
  assert.equal(await doctor(c), 0, o.out);
  assert.doesNotMatch(o.out, /FAIL/);
});

test('doctor says skip (not ok) for the Dokploy check when credentials are not in the local env', async () => {
  const { o, c } = doctorCtx(installed(), fakeGh());
  assert.equal(await doctor(c), 0);
  assert.match(o.out, /skip.*Dokploy/i);
});

test('doctor does not fail on missing Docker unless run with --on-runner (it checks the machine it runs on)', async () => {
  const gh = fakeGh({ runner: 'staging', runners: [{ name: 'r1', status: 'online', labels: ['self-hosted', 'staging'] }] });
  const noDocker = { status: 1 };
  const a = doctorCtx(installed(), gh);
  a.c.deps.exec = () => noDocker;
  assert.equal(await doctor(a.c), 0, a.o.out);
  assert.match(a.o.out, /skip.*docker/i);
  assert.match(a.o.out, /--on-runner/);
  const b = doctorCtx(installed(), gh);
  b.c.deps.exec = () => noDocker;
  b.c.flags = { 'on-runner': true };
  assert.equal(await doctor(b.c), 1);
  assert.match(b.o.out, /FAIL.*docker/i);
});

test('doctor does not FAIL a runner it could not fully list (org runners unreadable); it says it could not verify', async () => {
  const runners = Object.assign([], { partial: true });
  const { o, c } = doctorCtx(installed(), fakeGh({ runner: 'shared', runners }));
  assert.equal(await doctor(c), 0, o.out);
  assert.match(o.out, /skip.*runner/i);
});

test('doctor: a git failure is reported as "could not check" for gitlinks, not as a pass', async () => {
  const { o, c } = doctorCtx(installed(), fakeGh());
  c.deps.exec = () => ({ status: 128, stdout: '', stderr: 'fatal: detected dubious ownership' });
  assert.equal(await doctor(c), 0, o.out);
  assert.match(o.out, /skip.*(gitlink|submodule)/i);
});

test('doctor --on-runner checks Docker even for a hosted runner label', async () => {
  const { o, c } = doctorCtx(installed(), fakeGh());
  c.deps.exec = (cmd) => (cmd === 'docker' ? { status: 1 } : { status: 0, stdout: '' });
  c.flags = { 'on-runner': true };
  assert.equal(await doctor(c), 1);
  assert.match(o.out, /FAIL.*docker/i);
});

test('doctor matches runner labels case-insensitively and passes if ANY matching runner is online', async () => {
  const runners = [{ name: 'a', status: 'offline', labels: ['self-hosted', 'Staging'] }, { name: 'b', status: 'online', labels: ['self-hosted', 'STAGING'] }];
  const { o, c } = doctorCtx(installed(), fakeGh({ runner: 'staging', runners }));
  assert.equal(await doctor(c), 0, o.out);
});

test('doctor does not FAIL a secret that is missing from a list it could only read partially', async () => {
  const secrets = Object.assign(['DOKPLOY_URL', 'DOKPLOY_APPLICATION_ID'], { partial: true });
  const { o, c } = doctorCtx(installed(), fakeGh({ secrets }));
  assert.equal(await doctor(c), 0, o.out);
  assert.match(o.out, /skip.*DOKPLOY_API_KEY/i);
});

test('doctor --skip-runner-check does not fail a larger GitHub-hosted runner label that no self-hosted runner has', async () => {
  const gh = fakeGh({ runner: 'ubuntu-latest-4-cores', runners: [] });
  const without = doctorCtx(installed(), gh);
  assert.equal(await doctor(without.c), 1, without.o.out);
  const skipped = doctorCtx(installed(), gh);
  skipped.c.flags = { 'skip-runner-check': true };
  assert.equal(await doctor(skipped.c), 0, skipped.o.out);
});

test('doctor fails when the installed files are from another dokstage version, and says which way to fix it', async () => {
  const older = installed();
  writeFileSync(join(older, '.dokstage/VERSION'), '0.0.1\n');
  const a = doctorCtx(older, fakeGh());
  assert.equal(await doctor(a.c), 1);
  assert.match(a.o.out, new RegExp(`FAIL installed files match this CLI - installed 0\\.0\\.1, this CLI is ${CLI_VERSION.replace(/\./g, '\\.')}: run dokstage upgrade`));
  const newer = installed();
  writeFileSync(join(newer, '.dokstage/VERSION'), '99.0.0\n');
  const b = doctorCtx(newer, fakeGh());
  assert.equal(await doctor(b.c), 1);
  assert.match(b.o.out, /FAIL installed files match this CLI - installed 99\.0\.0, this CLI is .*: update the CLI \(npx dokstage@latest doctor\)/);
  const same = doctorCtx(installed(), fakeGh());
  await doctor(same.c);
  assert.match(same.o.out, /ok {3}installed files match this CLI\n/);
});
