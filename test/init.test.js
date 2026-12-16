import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeRepo } from './helpers.js';
import { createGh } from '../src/lib/github.js';
import { renderTemplate, installFiles, buildBundle } from '../src/lib/templates.js';
import init from '../src/commands/init.js';

// --- createGh -------------------------------------------------------------
const execFrom = (script) => {
  const calls = [];
  const exec = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, input: opts.input });
    const key = [cmd, ...args].join(' ');
    const hit = Object.entries(script).find(([k]) => key.startsWith(k));
    return hit ? hit[1] : { status: 0, stdout: '', stderr: '' };
  };
  exec.calls = calls;
  return exec;
};
const ok = (stdout = '') => ({ status: 0, stdout, stderr: '' });
const bad = { status: 1, stdout: '', stderr: 'x' };
const healthy = { 'git rev-parse --show-toplevel': ok('/x\n'), 'gh --version': ok('gh 2'), 'gh auth status': ok(), 'git rev-parse': ok('true'), 'git remote get-url': ok('https://github.com/acme/web.git\n') };

test('assertReady fails with a one-line fix for each missing precondition', () => {
  const cases = [
    [{ ...healthy, 'gh --version': bad }, /gh/i],
    [{ ...healthy, 'gh auth status': bad }, /gh auth login/],
    [{ ...healthy, 'git rev-parse': bad }, /git init/],
    [{ ...healthy, 'git remote get-url': bad }, /origin/],
  ];
  for (const [script, re] of cases) {
    assert.throws(() => createGh({ exec: execFrom(script) }).assertReady('/x'), (e) => re.test(e.message) && !e.message.includes('\n'));
  }
});

test('assertReady parses owner/name from https and ssh origins', () => {
  assert.deepEqual(createGh({ exec: execFrom(healthy) }).assertReady('/x'), { repo: 'acme/web' });
  const ssh = { ...healthy, 'git remote get-url': ok('git@github.com:acme/api.git\n') };
  assert.deepEqual(createGh({ exec: execFrom(ssh) }).assertReady('/x'), { repo: 'acme/api' });
});

test('setSecret passes the value on stdin and never in argv', () => {
  const exec = execFrom({});
  createGh({ exec }).setSecret('acme/web', 'DOKPLOY_API_KEY', 'S3CRET-VALUE');
  const c = exec.calls[0];
  assert.equal(c.input, 'S3CRET-VALUE');
  assert.equal(c.args.join(' ').includes('S3CRET-VALUE'), false);
  assert.deepEqual(c.args.slice(0, 3), ['secret', 'set', 'DOKPLOY_API_KEY']);
});

// --- templates ------------------------------------------------------------
test('renderTemplate substitutes pins and throws on unknown keys', () => {
  const v = { actions: { 'a/b': 'a'.repeat(40) }, images: { x: 'img@sha256:1' }, tools: { t: '1.0' } };
  assert.equal(renderTemplate('{{action:a/b}} {{image:x}} {{tool:t}}', v), `a/b@${'a'.repeat(40)} img@sha256:1 1.0`);
  assert.throws(() => renderTemplate('{{image:unknown}}', v), /unknown/);
});

test('installFiles never overwrites without force', () => {
  const dir = makeRepo({ 'a.txt': 'old' });
  const r = installFiles({ targetDir: dir, files: [{ dest: 'a.txt', content: 'new' }, { dest: 'sub/b.txt', content: 'b' }], force: false });
  assert.deepEqual(r, { written: ['sub/b.txt'], skipped: ['a.txt'] });
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'old');
  installFiles({ targetDir: dir, files: [{ dest: 'a.txt', content: 'new' }], force: true });
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'new');
});

// --- init -----------------------------------------------------------------
const ENV = { DOKPLOY_URL: 'https://d.example', DOKPLOY_API_KEY: 'KEY-123', DOKPLOY_PROJECT: 'testing', DOKPLOY_APP: 'my-web', STAGING_BRANCH: 'staging', HEALTH_URL: 'https://s.example/health' };

function setup({ flags = { yes: true }, env = ENV, ready = true, appId = 'APP-1' } = {}) {
  const cwd = makeRepo({ 'package.json': '{}' });
  const gh = {
    calls: [],
    assertReady() { if (!ready) throw new Error('gh is not logged in. Run: gh auth login'); return { repo: 'acme/web' }; },
    setSecret(repo, n, v) { this.calls.push(['secret', n, v]); },
    setVariable(repo, n, v) { this.calls.push(['var', n, v]); },
    deleteSecret(repo, n) { this.calls.push(['delete', n]); },
    deleteVariable() {},
  };
  const o = { out: '', err: '' };
  const ctx = {
    positional: [], flags, cwd, env,
    io: { out: (s) => (o.out += s), err: (s) => (o.err += s) },
    deps: { gh, createClient: () => ({ getApplicationId: async () => appId }) },
  };
  return { cwd, gh, o, ctx };
}

test('init writes nothing when gh is not ready', async () => {
  const s = setup({ ready: false });
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /gh auth login/);
  assert.equal(existsSync(join(s.cwd, '.github')), false);
  assert.equal(existsSync(join(s.cwd, '.dokstage')), false);
});

test('init --dry-run writes nothing and sets nothing', async () => {
  const s = setup({ flags: { yes: true, 'dry-run': true } });
  assert.equal(await init(s.ctx), 0);
  assert.equal(existsSync(join(s.cwd, '.github')), false);
  assert.deepEqual(s.gh.calls, []);
  assert.match(s.o.out, /dokstage-staging\.yml/);
});

test('init --yes writes workflow and runtime, sets secrets with the resolved app id and variables', async () => {
  const s = setup();
  assert.equal(await init(s.ctx), 0);
  const wf = readFileSync(join(s.cwd, '.github/workflows/dokstage-staging.yml'), 'utf8');
  assert.doesNotMatch(wf, /\{\{(action|image|tool):/);
  for (const f of ['stage.mjs', 'run-steps.mjs', 'wait-deploy.mjs', 'health-check.mjs', 'notify.mjs', 'dokploy.mjs', 'steps.mjs', 'mini-yaml.mjs', 'lint-build.sh', 'VERSION']) {
    assert.ok(existsSync(join(s.cwd, '.dokstage', f)), f);
  }
  assert.ok(existsSync(join(s.cwd, '.dokstage/steps/.gitkeep')));
  const secrets = Object.fromEntries(s.gh.calls.filter((c) => c[0] === 'secret').map((c) => [c[1], c[2]]));
  assert.equal(secrets.DOKPLOY_APPLICATION_ID, 'APP-1');
  assert.equal(secrets.DOKPLOY_API_KEY, 'KEY-123');
  const vars = Object.fromEntries(s.gh.calls.filter((c) => c[0] === 'var').map((c) => [c[1], c[2]]));
  assert.equal(vars.STAGING_BRANCH, 'staging');
  assert.equal(vars.SCAN_MODE, undefined);
  assert.equal(vars.STAGING_RUNNER, 'ubuntu-latest');
  for (const f of ['.github/workflows/dokstage-staging.yml', '.dokstage/stage.mjs']) {
    const t = readFileSync(join(s.cwd, f), 'utf8');
    assert.equal(t.includes('KEY-123') || t.includes('d.example'), false);
  }
});

test('running init twice skips existing files unless --force', async () => {
  const s = setup();
  await init(s.ctx);
  const wfPath = join(s.cwd, '.github/workflows/dokstage-staging.yml');
  writeFileSync(wfPath, 'edited');
  s.o.out = '';
  assert.equal(await init(s.ctx), 0);
  assert.equal(readFileSync(wfPath, 'utf8'), 'edited');
  assert.match(s.o.out, /skipped/i);
  s.ctx.flags = { yes: true, force: true };
  await init(s.ctx);
  assert.notEqual(readFileSync(wfPath, 'utf8'), 'edited');
});

test('init exits 1 before writing when the Dokploy app cannot be resolved', async () => {
  const s = setup({ appId: null });
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /testing\/my-web/);
  assert.equal(existsSync(join(s.cwd, '.github')), false);
});

test('init --yes names every missing required value', async () => {
  const s = setup({ env: { DOKPLOY_URL: 'https://d.example' } });
  assert.equal(await init(s.ctx), 1);
  for (const n of ['DOKPLOY_API_KEY', 'DOKPLOY_PROJECT', 'DOKPLOY_APP', 'HEALTH_URL']) assert.match(s.o.err, new RegExp(n));
  assert.equal(existsSync(join(s.cwd, '.github')), false);
});

test('the RENDERED workflow has valid uses: references (owner/name@sha), not a bare sha', () => {
  const wf = buildBundle().find((f) => f.dest === '.github/workflows/dokstage-staging.yml').content;
  const uses = [...wf.matchAll(/^\s*(?:- )?uses:\s*(\S+)/gm)].map((m) => m[1]);
  assert.ok(uses.length >= 2);
  for (const u of uses) assert.match(u, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, u);
});

// --- runner label check ---------------------------------------------------
const runnersFor = (runners) => ({ listRunners: () => runners });
const RUNNER = [{ name: 'test-webapp', status: 'online', labels: ['self-hosted', 'Linux', 'X64'] }];

function withRunners(runners, extra = {}) {
  const s = setup({ env: { ...ENV, STAGING_RUNNER: 'test-webapp' }, ...extra });
  s.ctx.deps.gh = { ...s.gh, listRunners: runners instanceof Error ? () => { throw runners; } : runnersFor(runners).listRunners };
  s.gh.calls = s.ctx.deps.gh.calls;
  return s;
}

test('init refuses a runner label that no runner has, and says a runner NAME is not a label', async () => {
  const s = withRunners(RUNNER);
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /test-webapp/);
  assert.match(s.o.err, /name/i);
  assert.match(s.o.err, /self-hosted/);
  assert.equal(existsSync(join(s.cwd, '.github')), false);
  assert.deepEqual(s.gh.calls, []);
});

test('init accepts a label that a runner has (case-insensitive) and ubuntu-latest without asking GitHub', async () => {
  const ok = withRunners([{ name: 'r', status: 'online', labels: ['self-hosted', 'Test-Webapp'] }]);
  assert.equal(await init(ok.ctx), 0, ok.o.err);
  const hosted = setup();
  hosted.ctx.deps.gh.listRunners = () => { throw new Error('must not be called'); };
  assert.equal(await init(hosted.ctx), 0, hosted.o.err);
});

test('init skips the runner check when GitHub will not list runners, and when --skip-runner-check is passed', async () => {
  assert.equal(await init(withRunners(new Error('403')).ctx), 0);
  const s = withRunners(RUNNER);
  s.ctx.flags = { yes: true, 'skip-runner-check': true };
  assert.equal(await init(s.ctx), 0, s.o.err);
});

test('the runner prompt says the label is not the runner name', async () => {
  const asked = [];
  const s = setup({ flags: {} });
  s.ctx.io.prompt = async (q, o) => { asked.push(q); return o.default ?? 'x'; };
  await init(s.ctx);
  assert.match(asked.find((q) => /runner/i.test(q)), /not the runner('|’)?s name/i);
});

test('assertReady refuses to run from a subfolder of the repo (GitHub only reads workflows at the root)', () => {
  const sub = { ...healthy, 'git rev-parse --show-toplevel': ok('/repo/root\n') };
  assert.throws(() => createGh({ exec: execFrom(sub) }).assertReady('/repo/root/packages/api'), (e) => /root/.test(e.message) && /\/repo\/root/.test(e.message) && !e.message.includes('\n'));
  assert.deepEqual(createGh({ exec: execFrom({ ...healthy, 'git rev-parse --show-toplevel': ok('/repo/root\n') }) }).assertReady('/repo/root'), { repo: 'acme/web' });
});

test('createGh paginates and merges org-level secrets, variables and runners, and flags an unreadable org list as partial', () => {
  const runner = (id, name, labels) => JSON.stringify({ id, name, status: 'online', labels: labels.map((n) => ({ name: n })) });
  const script = {
    'gh api --paginate repos/acme/web/actions/secrets': ok('REPO_S\n'),
    'gh api --paginate repos/acme/web/actions/organization-secrets': ok('ORG_S\n'),
    'gh api --paginate repos/acme/web/actions/variables': ok('REPO_V\n'),
    'gh api --paginate repos/acme/web/actions/organization-variables': ok('ORG_V\n'),
    'gh api --paginate repos/acme/web/actions/runners': ok(`${runner(1, 'r1', ['self-hosted'])}\n`),
    'gh api --paginate orgs/acme/actions/runners': ok(`${runner(2, 'org-r', ['self-hosted', 'shared'])}\n`),
  };
  const gh = createGh({ exec: execFrom(script) });
  assert.deepEqual([...gh.listSecrets('acme/web')].sort(), ['ORG_S', 'REPO_S']);
  assert.deepEqual([...gh.listVariables('acme/web')].sort(), ['ORG_V', 'REPO_V']);
  const runners = gh.listRunners('acme/web');
  assert.deepEqual(runners.map((r) => r.name), ['r1', 'org-r']);
  assert.notEqual(runners.partial, true);
  // personal-account repo: the org endpoints 404, which is normal and not "partial"
  const nf = { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
  const personal = { ...script, 'gh api --paginate orgs/acme/actions/runners': nf, 'gh api --paginate repos/acme/web/actions/organization-secrets': nf };
  const gh2 = createGh({ exec: execFrom(personal) });
  assert.deepEqual([...gh2.listSecrets('acme/web')], ['REPO_S']);
  assert.notEqual(gh2.listSecrets('acme/web').partial, true);
  assert.notEqual(gh2.listRunners('acme/web').partial, true);
  // the org exists but we may not read it (403): the lists are incomplete, and say so
  const denied = { status: 1, stdout: '', stderr: 'gh: Must have admin rights (HTTP 403)' };
  const gh3 = createGh({ exec: execFrom({ ...script, 'gh api --paginate orgs/acme/actions/runners': denied, 'gh api --paginate repos/acme/web/actions/organization-secrets': denied }) });
  assert.equal(gh3.listRunners('acme/web').partial, true);
  assert.equal(gh3.listSecrets('acme/web').partial, true);
});

test('assertReady rejects "inside .git" (work-tree false) and accepts an origin URL with a trailing slash', () => {
  const insideGit = { 'git rev-parse --is-inside-work-tree': ok('false\n'), ...healthy }; // specific key first: the fake takes the first prefix match
  assert.throws(() => createGh({ exec: execFrom(insideGit) }).assertReady('/x'), /git/i);
  const slash = { ...healthy, 'git remote get-url': ok('https://github.com/acme/web/\n') };
  assert.deepEqual(createGh({ exec: execFrom(slash) }).assertReady('/x'), { repo: 'acme/web' });
});

test('init validates the URLs before doing anything', async () => {
  const noScheme = setup({ env: { ...ENV, DOKPLOY_URL: 'dokploy.example.com' } });
  assert.equal(await init(noScheme.ctx), 1);
  assert.match(noScheme.o.err, /DOKPLOY_URL/);
  const badHealth = setup({ env: { ...ENV, HEALTH_URL: 'not a url' } });
  assert.equal(await init(badHealth.ctx), 1);
  assert.match(badHealth.o.err, /HEALTH_URL/);
});

test('init warns that an http:// Dokploy URL sends the API key in clear text, but continues', async () => {
  const s = setup({ env: { ...ENV, DOKPLOY_URL: 'http://dokploy.example.com:3000' } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.match(s.o.err, /clear text|unencrypted|not encrypted/i);
});

test('an incomplete runner list (org runners unreadable) warns instead of blocking init', async () => {
  const s = withRunners(Object.assign([...RUNNER], { partial: true }));
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.match(s.o.err, /could not (fully )?verify|unable to verify|incomplete/i);
});

test('GitHub-hosted labels other than ubuntu-latest are accepted without asking for runners', async () => {
  for (const label of ['ubuntu-24.04', 'windows-latest', 'macos-14']) {
    const s = setup({ env: { ...ENV, STAGING_RUNNER: label } });
    s.ctx.deps.gh.listRunners = () => { throw new Error('must not be called'); };
    assert.equal(await init(s.ctx), 0, `${label}: ${s.o.err}`);
  }
});

test('when runners cannot be listed, init says the label could not be verified', async () => {
  const s = withRunners(new Error('403'));
  assert.equal(await init(s.ctx), 0);
  assert.match(s.o.err, /could not verify/i);
});

test('an app name that exists in two Dokploy environments needs DOKPLOY_ENVIRONMENT; init never guesses', async () => {
  const ambiguous = async (_p, _a, env) => {
    if (!env) throw new Error('Application "my-web" exists in more than one environment (production, staging)');
    return env === 'staging' ? 'STAGE-ID' : 'PROD-ID';
  };
  const a = setup();
  a.ctx.deps.createClient = () => ({ getApplicationId: ambiguous });
  assert.equal(await init(a.ctx), 1);
  assert.match(a.o.err, /DOKPLOY_ENVIRONMENT/);
  assert.equal(existsSync(join(a.cwd, '.github')), false);
  const b = setup({ env: { ...ENV, DOKPLOY_ENVIRONMENT: 'staging' } });
  b.ctx.deps.createClient = () => ({ getApplicationId: ambiguous });
  assert.equal(await init(b.ctx), 0, b.o.err);
  assert.equal(b.gh.calls.find((c) => c[1] === 'DOKPLOY_APPLICATION_ID')[2], 'STAGE-ID');
});

test('an empty answer to the environment question stops init at once', async () => {
  const s = setup({ flags: { 'skip-runner-check': true } });
  let asks = 0;
  s.ctx.deps.createClient = () => ({ getApplicationId: async () => { throw new Error('Application "my-web" exists in more than one environment (production, staging)'); } });
  s.ctx.io.prompt = async (q, o) => (/Environment/.test(q) ? (asks++, '') : o.default ?? '');
  assert.equal(await init(s.ctx), 1);
  assert.equal(asks, 1);
  assert.match(s.o.err, /No environment given\. Set DOKPLOY_ENVIRONMENT/);
  assert.equal(existsSync(join(s.cwd, '.github')), false);
});

test('a Dokploy API error is reported as a failed lookup, not as unreachable', async () => {
  const s = setup();
  s.ctx.deps.createClient = () => ({ getApplicationId: async () => { throw new Error('project testing not found'); } });
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /Dokploy lookup failed: project testing not found/);
});

test('installFiles refuses to write through a symlink that leaves the repository, or onto a symlinked file', async () => {
  const { symlinkSync, mkdtempSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const outside = mkdtempSync(join(tmpdir(), 'outside-'));
  const dir = makeRepo({});
  symlinkSync(outside, join(dir, '.dokstage'));
  assert.throws(() => installFiles({ targetDir: dir, files: [{ dest: '.dokstage/x.mjs', content: 'x' }], force: true }), /outside|symlink/i);
  const dir2 = makeRepo({});
  mkdirSync(join(dir2, '.github/workflows'), { recursive: true });
  symlinkSync(join(outside, 'target.yml'), join(dir2, '.github/workflows/dokstage-staging.yml'));
  assert.throws(() => installFiles({ targetDir: dir2, files: [{ dest: '.github/workflows/dokstage-staging.yml', content: 'x' }], force: true }), /symlink/i);
});

test('--skip-github still refuses to write workflows into a subfolder of the repository', async () => {
  const s = setup({ flags: { yes: true, 'skip-github': true } });
  s.ctx.deps.exec = (cmd, args) => (args.includes('--show-toplevel') ? { status: 0, stdout: '/some/other/root\n', stderr: '' } : { status: 0, stdout: '', stderr: '' });
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /repository root/);
  assert.equal(existsSync(join(s.cwd, '.github')), false);
  const outside = setup({ flags: { yes: true, 'skip-github': true } });
  outside.ctx.deps.exec = () => ({ status: 128, stdout: '', stderr: 'not a git repository' });
  assert.equal(await init(outside.ctx), 0, outside.o.err);
});

test('--yes trims values and treats empty values as unset, so STAGING_BRANCH="" gets the default instead of being skipped', async () => {
  const s = setup({ env: { ...ENV, STAGING_BRANCH: '', DOKPLOY_URL: '  https://d.example  ' } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.equal(s.gh.calls.find((c) => c[1] === 'STAGING_BRANCH')[2], 'staging');
  assert.equal(s.gh.calls.find((c) => c[1] === 'DOKPLOY_URL')[2], 'https://d.example');
});

test('when GitHub settings fail halfway, init says what was already written and that re-running is safe', async () => {
  const s = setup();
  s.gh.setVariable = () => { throw new Error('setting variable HEALTH_URL failed: rate limited'); };
  s.ctx.deps.gh = s.gh;
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /rate limited/);
  assert.match(s.o.err, /already written|were written/i);
  assert.match(s.o.err, /re-run/i);
});

test('GitHub API answers that mean "no org here" (404, and 422 for personal-account repos) are not "partial"', () => {
  const runner = JSON.stringify({ id: 1, name: 'r1', status: 'online', labels: [{ name: 'self-hosted' }] });
  const e422 = { status: 1, stdout: '', stderr: 'gh: Validation Failed (HTTP 422)' };
  const e404 = { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
  const gh = createGh({ exec: execFrom({
    'gh api --paginate repos/me/web/actions/secrets': ok('S\n'),
    'gh api --paginate repos/me/web/actions/organization-secrets': e422,
    'gh api --paginate repos/me/web/actions/variables': ok('V\n'),
    'gh api --paginate repos/me/web/actions/organization-variables': e422,
    'gh api --paginate repos/me/web/actions/runners': ok(`${runner}\n`),
    'gh api --paginate orgs/me/actions/runners': e404,
  }) });
  for (const list of [gh.listSecrets('me/web'), gh.listVariables('me/web'), gh.listRunners('me/web')]) assert.equal(list.partial, false);
});

test('getVariable falls back to the org-level variables shared with the repo', () => {
  const gh = createGh({ exec: execFrom({
    'gh variable get': { status: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' },
    'gh api --paginate repos/acme/web/actions/organization-variables': ok('my-runner\n'),
  }) });
  assert.equal(gh.getVariable('acme/web', 'STAGING_RUNNER'), 'my-runner');
  const none = createGh({ exec: execFrom({ 'gh variable get': { status: 1, stdout: '', stderr: 'nope' }, 'gh api --paginate repos/acme/web/actions/organization-variables': ok('') }) });
  assert.throws(() => none.getVariable('acme/web', 'STAGING_RUNNER'), /STAGING_RUNNER/);
});

test('installFiles checks every destination before writing any, so a bad symlink never leaves a half install', async () => {
  const { symlinkSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const outside = mkdtempSync(join(tmpdir(), 'outside-'));
  const dir = makeRepo({});
  symlinkSync(outside, join(dir, '.dokstage'));
  assert.throws(() => installFiles({ targetDir: dir, files: [{ dest: '.github/workflows/a.yml', content: 'a' }, { dest: '.dokstage/b.mjs', content: 'b' }], force: true }), /symlink/);
  assert.equal(existsSync(join(dir, '.github/workflows/a.yml')), false);
});

test('init and add report an unsafe symlink as one clear line, not a stack trace', async () => {
  const { symlinkSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const s = setup();
  symlinkSync(mkdtempSync(join(tmpdir(), 'outside-')), join(s.cwd, '.dokstage'));
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /Refusing to write/);
  const { default: add } = await import('../src/commands/add.js');
  const o = { out: '', err: '' };
  assert.equal(await add({ positional: ['test'], flags: {}, cwd: s.cwd, env: {}, io: { out: (x) => (o.out += x), err: (x) => (o.err += x) }, deps: {} }), 1);
  assert.match(o.err, /Refusing to write/);
});

test('a network failure while checking the gh login is reported as a network problem, not as "not logged in"', () => {
  const flaky = { ...healthy, 'gh auth status': { status: 1, stdout: '', stderr: 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com' } };
  assert.throws(() => createGh({ exec: execFrom(flaky) }).assertReady('/x'), (e) => /could not reach GitHub/i.test(e.message) && !/gh auth login/.test(e.message) && !e.message.includes('\n'));
  // a real logout still says how to log in
  assert.throws(() => createGh({ exec: execFrom({ ...healthy, 'gh auth status': { status: 1, stdout: '', stderr: 'You are not logged into any GitHub hosts. Run gh auth login to authenticate.' } }) }).assertReady('/x'), /gh auth login/);
});

test('re-running init keeps the values already set in GitHub (a branch, a self-hosted runner) instead of resetting them to defaults', async () => {
  const existing = { STAGING_RUNNER: 'staging', STAGING_BRANCH: 'release', HEALTH_URL: 'https://old.example/h' };
  const env = { ...ENV };
  delete env.STAGING_BRANCH;
  delete env.HEALTH_URL;
  const s = setup({ env, flags: { yes: true, 'skip-runner-check': true } });
  s.ctx.deps.gh.variableValues = () => existing;
  env.HEALTH_URL = 'https://new.example/h'; // an explicit answer still wins
  assert.equal(await init(s.ctx), 0, s.o.err);
  const vars = Object.fromEntries(s.gh.calls.filter((c) => c[0] === 'var').map((c) => [c[1], c[2]]));
  assert.equal(vars.STAGING_RUNNER, 'staging');
  assert.equal(vars.STAGING_BRANCH, 'release');
  assert.equal(vars.HEALTH_URL, 'https://new.example/h');
  // interactive: the prompt offers the existing value as the default
  const asked = {};
  const p = setup({ env: {}, flags: { 'skip-runner-check': true } });
  p.ctx.deps.gh.variableValues = () => existing;
  p.ctx.io.prompt = async (q, o) => { asked[q] = o.default; return o.default ?? 'https://x.example'; };
  await init(p.ctx);
  assert.ok(!Object.keys(asked).some((q) => /scan mode/i.test(q)), JSON.stringify(asked));
  assert.ok(Object.entries(asked).some(([q, d]) => /Runner LABEL/.test(q) && d === 'staging'));
});

test('--skip-github says plainly that no secrets or variables were set', async () => {
  const s = setup({ flags: { yes: true, 'skip-github': true } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.match(s.o.out, /--skip-github/);
  assert.match(s.o.out, /not set|NOT set/i);
  assert.match(s.o.out, /Set the secret DOKPLOY_APPLICATION_ID to: APP-1\n/);
});

test('only real GitHub-hosted labels skip the runner check; ubuntu-staging is a custom label', async () => {
  const { isGithubHostedLabel } = await import('../src/lib/github.js');
  for (const l of ['ubuntu-latest', 'ubuntu-24.04', 'ubuntu-22.04-arm', 'windows-latest', 'windows-2022', 'windows-11-arm', 'macos-latest', 'macos-14', 'macos-15-intel', 'macos-14-xlarge']) assert.equal(isGithubHostedLabel(l), true, l);
  for (const l of ['ubuntu-staging', 'macos-ci', 'windows-build', 'self-hosted', 'staging', 'ubuntu']) assert.equal(isGithubHostedLabel(l), false, l);
});

// --- email provider ---------------------------------------------------------
const varsOf = (s) => Object.fromEntries(s.gh.calls.filter((c) => c[0] === 'var').map((c) => [c[1], c[2]]));
const secretsOf = (s) => Object.fromEntries(s.gh.calls.filter((c) => c[0] === 'secret').map((c) => [c[1], c[2]]));

test('init --yes with MAIL_PROVIDER=gmail sets the Gmail secrets and none for Resend', async () => {
  const s = setup({ env: { ...ENV, MAIL_PROVIDER: 'gmail', SMTP_USER: 'me@gmail.com', SMTP_PASSWORD: 'abcd efgh ijkl mnop', MAIL_TO: 'a@x.test' } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  const sec = secretsOf(s);
  assert.deepEqual([sec.SMTP_USER, sec.SMTP_PASSWORD, sec.MAIL_FROM, sec.MAIL_TO], ['me@gmail.com', 'abcd efgh ijkl mnop', 'me@gmail.com', 'a@x.test']);
  assert.equal(varsOf(s).MAIL_PROVIDER, 'gmail', 'the provider name is not a secret: GitHub would hide it everywhere in the log');
  assert.equal(Object.keys(sec).some((k) => k.startsWith('RESEND_') || ['MAIL_PROVIDER', 'SMTP_HOST', 'SMTP_PORT'].includes(k)), false);
});

test('init --yes with an old RESEND_* environment still sets up Resend, under the new names', async () => {
  const s = setup({ env: { ...ENV, RESEND_API_KEY: 'rk', RESEND_FROM_EMAIL: 'f@x.test', RESEND_TO_EMAILS: 'a@x.test' } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  const sec = secretsOf(s);
  assert.deepEqual([varsOf(s).MAIL_PROVIDER, sec.RESEND_API_KEY, sec.MAIL_FROM, sec.MAIL_TO], ['resend', 'rk', 'f@x.test', 'a@x.test']);
});

test('init --yes with generic SMTP sets host, port, login and addresses', async () => {
  const s = setup({ env: { ...ENV, MAIL_PROVIDER: 'smtp', SMTP_HOST: 'mail.x.test', SMTP_PORT: '2525', SMTP_USER: 'u', SMTP_PASSWORD: 'pw', MAIL_FROM: 'ci@x.test', MAIL_TO: 'a@x.test' } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  const sec = secretsOf(s);
  const v = varsOf(s);
  assert.deepEqual([v.MAIL_PROVIDER, v.SMTP_HOST, v.SMTP_PORT], ['smtp', 'mail.x.test', '2525']);
  assert.deepEqual([sec.SMTP_USER, sec.SMTP_PASSWORD, sec.MAIL_FROM, sec.MAIL_TO], ['u', 'pw', 'ci@x.test', 'a@x.test']);
});

test('init with no email settings leaves existing email secrets alone, and "none" switches email off explicitly', async () => {
  const quiet = setup();
  assert.equal(await init(quiet.ctx), 0);
  assert.equal([...Object.keys(secretsOf(quiet)), ...Object.keys(varsOf(quiet))].some((k) => k.startsWith('MAIL_') || k.startsWith('SMTP_') || k.startsWith('RESEND_')), false);
  const off = setup({ env: { ...ENV, MAIL_PROVIDER: 'none' } });
  assert.equal(await init(off.ctx), 0);
  assert.equal(varsOf(off).MAIL_PROVIDER, 'none');
});

test('init refuses a wrong email setup before writing anything, and names the missing value', async () => {
  const cases = [
    [{ MAIL_PROVIDER: 'sendgrid' }, /MAIL_PROVIDER/],
    [{ MAIL_PROVIDER: 'gmail', SMTP_USER: 'me@gmail.com', MAIL_TO: 'a@x.test' }, /SMTP_PASSWORD/],
    [{ MAIL_PROVIDER: 'gmail', SMTP_USER: 'me@gmail.com', SMTP_PASSWORD: 'x' }, /MAIL_TO/],
    [{ MAIL_PROVIDER: 'smtp', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test' }, /SMTP_HOST/],
    [{ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', SMTP_PORT: 'abc', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test' }, /SMTP_PORT/],
    [{ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', SMTP_USER: 'u', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test' }, /SMTP_PASSWORD/],
    [{ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'not-an-address', MAIL_TO: 'a@x.test' }, /MAIL_FROM/],
  ];
  for (const [extra, re] of cases) {
    const s = setup({ env: { ...ENV, ...extra } });
    assert.equal(await init(s.ctx), 1, JSON.stringify(extra));
    assert.match(s.o.err, re);
    assert.equal(existsSync(join(s.cwd, '.github')), false);
    assert.deepEqual(s.gh.calls, []);
  }
});

test('interactive init asks which email service, then only that service\'s questions', async () => {
  const ask = async (provider, extra = {}) => {
    const asked = [];
    const s = setup({ flags: {}, env: {} });
    const answers = { 'Dokploy URL': 'https://d.example', 'Dokploy API key': 'KEY-123', 'project name': 'testing', 'application name': 'my-web', 'health URL': 'https://s.example/h', 'Email': provider, ...extra };
    s.ctx.io.prompt = async (q, o) => { asked.push(q); const hit = Object.entries(answers).find(([k]) => q.includes(k)); return hit ? hit[1] : (o.default ?? ''); };
    const code = await init(s.ctx);
    return { asked, s, code };
  };
  const gmail = await ask('gmail', { 'Gmail address': 'me@gmail.com', 'app password': 'abcd efgh', 'Send reports to': 'a@x.test' });
  assert.equal(gmail.code, 0, gmail.s.o.err);
  assert.ok(gmail.asked.some((q) => /Email/.test(q) && /resend/.test(q) && /gmail/.test(q) && /smtp/.test(q) && /none/.test(q)));
  assert.equal(gmail.asked.some((q) => /Resend API key|SMTP host/i.test(q)), false);
  assert.equal(secretsOf(gmail.s).SMTP_USER, 'me@gmail.com');
  const skipped = await ask('');
  assert.equal(skipped.code, 0, skipped.s.o.err);
  assert.equal(skipped.asked.filter((q) => !/^Email/.test(q) && /Gmail|SMTP|Resend|Send reports/i.test(q)).length, 0);
  assert.equal([...Object.keys(secretsOf(skipped.s)), ...Object.keys(varsOf(skipped.s))].some((k) => k.startsWith('MAIL_')), false);
  const smtp = await ask('smtp', { 'SMTP host': 'mail.x.test', 'Send reports from': 'ci@x.test', 'Send reports to': 'a@x.test' });
  assert.equal(smtp.code, 0, smtp.s.o.err);
  assert.equal(varsOf(smtp.s).SMTP_PORT, '587');
});

test('the workflow Notify step passes every email setting', () => {
  const wf = buildBundle().find((f) => f.dest === '.github/workflows/dokstage-staging.yml').content;
  const notify = wf.slice(wf.indexOf('- name: Notify'));
  for (const n of ['MAIL_FROM', 'MAIL_TO', 'SMTP_USER', 'SMTP_PASSWORD', 'RESEND_API_KEY', 'RESEND_TO_EMAILS', 'RESEND_FROM_EMAIL']) {
    assert.match(notify, new RegExp(`${n}: \\$\\{\\{ secrets\\.${n} \\}\\}`), n);
  }
  for (const n of ['MAIL_PROVIDER', 'SMTP_HOST', 'SMTP_PORT']) assert.match(notify, new RegExp(`${n}: \\$\\{\\{ vars\\.${n} \\}\\}`), `${n} is a variable`);
});

test('choosing an email service removes the secrets of the others and any optional value left blank (a stale Gmail login must not reach a relay)', async () => {
  const deleted = [];
  const s = setup({ env: { ...ENV, MAIL_PROVIDER: 'smtp', SMTP_HOST: 'relay.x.test', MAIL_FROM: 'ci@x.test', MAIL_TO: 'a@x.test' } });
  s.gh.deleteSecret = (repo, n) => deleted.push(n);
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.deepEqual(deleted.sort(), ['RESEND_API_KEY', 'SMTP_PASSWORD', 'SMTP_USER']);
  assert.equal(deleted.some((n) => ['SMTP_HOST', 'SMTP_PORT', 'MAIL_PROVIDER'].includes(n)), false, 'variables are overwritten, not deleted');
  const g = setup({ env: { ...ENV, MAIL_PROVIDER: 'gmail', SMTP_USER: 'me@gmail.com', SMTP_PASSWORD: 'p', MAIL_TO: 'a@x.test' } });
  const del2 = [];
  g.gh.deleteSecret = (repo, n) => del2.push(n);
  await init(g.ctx);
  assert.deepEqual(del2.sort(), ['RESEND_API_KEY']);
  // blank answer or "none": nothing is deleted
  for (const env of [ENV, { ...ENV, MAIL_PROVIDER: 'none' }]) {
    const q = setup({ env });
    const d = [];
    q.gh.deleteSecret = (repo, n) => d.push(n);
    await init(q.ctx);
    assert.deepEqual(d, []);
  }
});

test('the dry run says which email secrets it would remove, and removes nothing', async () => {
  const s = setup({ flags: { yes: true, 'dry-run': true }, env: { ...ENV, MAIL_PROVIDER: 'gmail', SMTP_USER: 'me@gmail.com', SMTP_PASSWORD: 'p', MAIL_TO: 'a@x.test' } });
  s.gh.deleteSecret = () => { throw new Error('must not delete in a dry run'); };
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.match(s.o.out, /removes: RESEND_API_KEY \(/);
  assert.match(s.o.out, /variables: [^\n]*MAIL_PROVIDER/);
});

test('createGh deleteSecret deletes by name and treats "not found" as already gone', () => {
  const exec = execFrom({});
  createGh({ exec }).deleteSecret('acme/web', 'SMTP_USER');
  assert.deepEqual(exec.calls[0].args, ['secret', 'delete', 'SMTP_USER', '--repo', 'acme/web']);
  const gone = { status: 1, stdout: '', stderr: 'failed to delete secret SMTP_USER: HTTP 404: Not Found' };
  assert.doesNotThrow(() => createGh({ exec: execFrom({ 'gh secret delete': gone }) }).deleteSecret('acme/web', 'SMTP_USER'));
  assert.throws(() => createGh({ exec: execFrom({ 'gh secret delete': { status: 1, stdout: '', stderr: 'HTTP 403: forbidden' } }) }).deleteSecret('acme/web', 'X'), /403|deleting secret/);
});

test('an email service name that is only an inherited object key (constructor, toString) is refused', async () => {
  for (const name of ['constructor', 'toString', '__proto__']) {
    const s = setup({ env: { ...ENV, MAIL_PROVIDER: name } });
    const removed = [];
    s.gh.deleteSecret = (repo, n) => removed.push(n);
    assert.equal(await init(s.ctx), 1, name);
    assert.match(s.o.err, /MAIL_PROVIDER/);
    assert.deepEqual(removed, []);
  }
});

test('init --yes with only an old RESEND_API_KEY still succeeds: it warns and skips email instead of failing', async () => {
  const s = setup({ env: { ...ENV, RESEND_API_KEY: 'rk' } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.match(s.o.err, /email/i);
  assert.match(s.o.err, /MAIL_FROM|MAIL_TO/);
  assert.equal(Object.keys({ ...secretsOf(s), ...varsOf(s) }).some((k) => /^(MAIL_|SMTP_|RESEND_)/.test(k)), false);
  // an explicit choice that is incomplete is still an error
  const explicit = setup({ env: { ...ENV, MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'rk' } });
  assert.equal(await init(explicit.ctx), 1);
  assert.match(explicit.o.err, /MAIL_FROM/);
});

test('a leftover RESEND_API_KEY does not switch a repo already set to Gmail over to Resend', async () => {
  const s = setup({ env: { ...ENV, RESEND_API_KEY: 'rk', RESEND_FROM_EMAIL: 'f@x.test', RESEND_TO_EMAILS: 'a@x.test' } });
  s.gh.variableValues = () => ({ MAIL_PROVIDER: 'gmail' });
  const deleted = [];
  s.gh.deleteSecret = (repo, n) => deleted.push(n);
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.notEqual(varsOf(s).MAIL_PROVIDER, 'resend');
  assert.equal(secretsOf(s).RESEND_API_KEY, undefined);
  assert.deepEqual(deleted.filter((n) => n.startsWith('SMTP_')), []);
});

test('a RESEND_API_KEY still updates a repo already set to Resend (a key rotation)', async () => {
  const s = setup({ env: { ...ENV, RESEND_API_KEY: 'new-key', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test' } });
  s.gh.variableValues = () => ({ MAIL_PROVIDER: 'resend' });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.equal(secretsOf(s).RESEND_API_KEY, 'new-key');
});

test('init refuses a MAIL_TO that contains an invalid address, and names it', async () => {
  const s = setup({ env: { ...ENV, MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_FROM: 'f@x.test', MAIL_TO: 'dev@x.test, typo@' } });
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /MAIL_TO.*typo@/);
  assert.equal(existsSync(join(s.cwd, '.github')), false);
});

test('init --yes stops whenever the saved variables cannot be read, instead of resetting them to the defaults', async () => {
  // read through the API, which every gh has (older gh lacks `variable list --json`); a failed read is null, not "nothing saved"
  const exec = execFrom({ 'gh api': ok('{"name":"STAGING_BRANCH","value":"release"}\n{"name":"X","value":"a b"}\n') });
  assert.deepEqual(createGh({ exec }).variableValues('acme/web'), { STAGING_BRANCH: 'release', X: 'a b' });
  assert.ok(exec.calls[0].args.includes('repos/acme/web/actions/variables?per_page=100'));
  assert.equal(createGh({ exec: execFrom({ 'gh api': { status: 1, stdout: '', stderr: 'HTTP 403' } }) }).variableValues('acme/web'), null);
  // no .dokstage/VERSION here (on a branch where .dokstage is not committed), and still refused
  const s = setup();
  s.gh.variableValues = () => null;
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /gh api repos\/acme\/web\/actions\/variables/);
  assert.deepEqual(s.gh.calls.filter((c) => c[0] === 'var' || c[0] === 'secret'), []);
  // interactive: warns and offers the defaults
  const asked = setup({ flags: {} });
  asked.gh.variableValues = () => null;
  asked.ctx.io.prompt = async (q, o) => o.default ?? '';
  assert.equal(await init(asked.ctx), 0, asked.o.err);
  assert.match(asked.o.err, /WARNING/);
  assert.equal(varsOf(asked).STAGING_BRANCH, 'staging');
});

test('init over an install from another version points at upgrade, and --force will not downgrade a newer one', async () => {
  const { CLI_VERSION } = await import('../src/commands/upgrade.js');
  const at = (version, flags = { yes: true }) => {
    const s = setup({ flags });
    mkdirSync(join(s.cwd, '.dokstage'));
    writeFileSync(join(s.cwd, '.dokstage/VERSION'), `${version}\n`);
    return s;
  };
  const older = at('0.0.1');
  assert.equal(await init(older.ctx), 1);
  assert.match(older.o.err, /dokstage 0\.0\.1.*`dokstage upgrade`/);
  assert.equal(existsSync(join(older.cwd, '.github')), false);
  assert.equal(await init(at('0.0.1', { yes: true, force: true }).ctx), 0, 'with --force init rewrites every file');
  const newer = at('999.0.0', { yes: true, force: true });
  assert.equal(await init(newer.ctx), 1);
  assert.match(newer.o.err, /999\.0\.0.*this CLI is .*dokstage upgrade --force/);
  assert.equal(readFileSync(join(newer.cwd, '.dokstage/VERSION'), 'utf8'), '999.0.0\n');
  assert.equal(await init(at(CLI_VERSION).ctx), 0);
});

test('init leaves a default STAGING_BRANCH/STAGING_RUNNER unset when the org already has that variable', async () => {
  const env = { ...ENV };
  delete env.STAGING_BRANCH;
  const s = setup({ env });
  s.gh.variableValues = () => ({});
  s.gh.listVariables = () => ['STAGING_BRANCH', 'STAGING_RUNNER', 'OTHER'];
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.equal(varsOf(s).STAGING_BRANCH, undefined);
  assert.equal(varsOf(s).STAGING_RUNNER, undefined);
  assert.match(s.o.out, /keeping the org-level STAGING_BRANCH/);
  assert.match(s.o.out, /push to the branch in the org-level STAGING_BRANCH/, 'not the default "staging" the org value replaces');
  // a value given in the environment, or one already saved on the repo, is still written
  const t = setup({ env: { ...env, STAGING_RUNNER: 'ubuntu-latest' } });
  t.gh.variableValues = () => ({ STAGING_BRANCH: 'staging' });
  t.gh.listVariables = () => ['STAGING_BRANCH', 'STAGING_RUNNER'];
  assert.equal(await init(t.ctx), 0, t.o.err);
  assert.equal(varsOf(t).STAGING_BRANCH, 'staging');
  assert.equal(varsOf(t).STAGING_RUNNER, 'ubuntu-latest');
  // interactively the user saw the prompt: the branch they answered is written, even when it equals the default
  const i = setup({ flags: {}, env });
  i.gh.variableValues = () => ({});
  i.gh.listVariables = () => ['STAGING_BRANCH'];
  i.ctx.io.prompt = async (q, o) => (/Staging branch/.test(q) ? 'staging' : o.default ?? '');
  assert.equal(await init(i.ctx), 0, i.o.err);
  assert.equal(varsOf(i).STAGING_BRANCH, 'staging');
  assert.doesNotMatch(i.o.out, /keeping the org-level/);
  // the prompt offers the org's value, so pressing Enter keeps it rather than overriding it with "staging"
  const asked = {};
  const o = setup({ flags: {}, env });
  o.gh.variableValues = () => ({});
  o.gh.getVariable = (_repo, k) => (k === 'STAGING_BRANCH' ? 'main' : (() => { throw new Error('not set'); })());
  o.ctx.io.prompt = async (q, opt) => { asked[q] = opt.default; return opt.default ?? ''; };
  assert.equal(await init(o.ctx), 0, o.o.err);
  assert.ok(Object.entries(asked).some(([q, d]) => /Staging branch/.test(q) && d === 'main'), JSON.stringify(asked));
  assert.equal(varsOf(o).STAGING_BRANCH, 'main');
});

test('assertReady never prints credentials kept in a non-GitHub origin URL', () => {
  const leaky = { ...healthy, 'git remote get-url': ok('https://bob:ghp_SECRET@gitlab.example.com/acme/web.git\n') };
  assert.throws(() => createGh({ exec: execFrom(leaky) }).assertReady('/x'), (e) => /not a GitHub URL: https:\/\/gitlab\.example\.com\/acme\/web\.git$/.test(e.message) && !/SECRET|bob/.test(e.message));
});
