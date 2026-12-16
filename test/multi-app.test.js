// Several Dokploy applications in one repo (DOKPLOY_APPS).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isWorkspaceMember, parseApps } from '../templates/runtime/apps.mjs';
import { checkConfig } from '../templates/runtime/config-check.mjs';
import { runWaitDeploy } from '../templates/runtime/wait-deploy.mjs';
import { runHealth } from '../templates/runtime/health-check.mjs';
import { runNotify } from '../templates/runtime/notify.mjs';
import { createGh } from '../src/lib/github.js';
import init from '../src/commands/init.js';
import { runChecks } from '../src/commands/doctor.js';
import { CLI_VERSION } from '../src/commands/upgrade.js';
import { makeRepo } from './helpers.js';

const APPS = [
  { name: 'backend', id: 'B1', dir: 'backend', health: 'https://api.example.test/health' },
  { name: 'worker', id: 'W1', dir: 'worker', health: '' },
  { name: 'frontend', id: 'F1', dir: 'frontend', health: 'https://web.example.test/' },
];
const LIST = JSON.stringify(APPS);
const results = (dir) => JSON.parse(readFileSync(join(dir, 'dokstage/apps.json'), 'utf8'));

test('parseApps: unset means single-app mode; a list is returned in order', () => {
  assert.equal(parseApps({}), null);
  assert.equal(parseApps({ DOKPLOY_APPS: '  ' }), null);
  assert.deepEqual(parseApps({ DOKPLOY_APPS: LIST }), APPS);
});

test('parseApps rejects a list that could deploy the wrong thing', () => {
  const bad = (v, re) => assert.throws(() => parseApps({ DOKPLOY_APPS: typeof v === 'string' ? v : JSON.stringify(v) }), re);
  bad('{not json', /valid JSON/);
  bad([], /non-empty list/);
  bad([{ name: 'a' }], /"a" has no id/);
  bad([{ id: 'x' }], /name/);
  bad([APPS[0], APPS[0]], /twice/);
  bad([{ name: 'a', id: 'x', dir: '../other' }], /folder/);
  bad([{ name: 'a', id: 'x', dir: '/etc' }], /folder/);
  bad([{ name: 'a', id: 'x', health: 'nope' }], /health URL/);
});

test('config check with an app list needs no single id or HEALTH_URL, and rejects a broken list', () => {
  const env = { STAGING_BRANCH: 'staging', DOKPLOY_URL: 'https://d.example', DOKPLOY_API_KEY: 'k', DOKPLOY_APPS: LIST };
  assert.deepEqual(checkConfig(env).errors, []);
  assert.match(checkConfig({ ...env, DOKPLOY_APPS: '[' }).errors.join(), /DOKPLOY_APPS/);
});

function fakeDokploy(statusById) {
  const deployed = [];
  return {
    deployed,
    client: {
      listDeployments: async (id) => (deployed.includes(id) ? [{ deploymentId: `new-${id}`, status: statusById[id] ?? 'done' }] : []),
      deploy: async (id) => {
        if (statusById[id] === 'throws') throw new Error('HTTP 500');
        deployed.push(id);
      },
    },
  };
}
const deploy = (statusById) => {
  const temp = makeRepo();
  const d = fakeDokploy(statusById);
  return runWaitDeploy({ DOKPLOY_APPS: LIST, RUNNER_TEMP: temp }, d.client, { log: () => {}, intervalMs: 1, sleep: async () => {} }).then((code) => ({ code, temp, deployed: d.deployed }));
};

test('every app is deployed, one at a time, in list order', async () => {
  const r = await deploy({});
  assert.equal(r.code, 0);
  assert.deepEqual(r.deployed, ['B1', 'W1', 'F1']);
  assert.deepEqual(results(r.temp).map((a) => a.deploy), ['deployed', 'deployed', 'deployed']);
});

test('a failed app stops the ones after it, and each outcome is recorded', async () => {
  for (const how of ['error', 'throws']) {
    const r = await deploy({ W1: how });
    assert.equal(r.code, 1, how);
    assert.ok(!r.deployed.includes('F1'), how);
    assert.deepEqual(results(r.temp).map((a) => a.deploy), ['deployed', 'failed', 'skipped'], how);
  }
});

test('every app with a health URL is checked, even after one is unhealthy', async () => {
  const { temp } = await deploy({});
  const seen = [];
  const fetchImpl = async (url) => {
    seen.push(url);
    return { ok: !url.includes('api.'), status: 503 };
  };
  const code = await runHealth({ DOKPLOY_APPS: LIST, RUNNER_TEMP: temp }, { log: () => {}, fetchImpl, attempts: 1 });
  assert.equal(code, 1);
  assert.deepEqual(seen, [APPS[0].health, APPS[2].health]);
  assert.deepEqual(results(temp).map((a) => a.health), ['unhealthy', undefined, 'healthy']);
});

test('the email says what happened to each app', async () => {
  const { temp } = await deploy({ W1: 'error' });
  let body;
  const fetchImpl = async (_u, o) => {
    body = JSON.parse(o.body);
    return { ok: true, text: async () => '' };
  };
  await runNotify({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'a@example.test', MAIL_TO: 'b@example.test', RUNNER_TEMP: temp, JOB_STATUS: 'failure' }, { fetchImpl, log: () => {} });
  for (const part of [body.text, body.html]) {
    for (const line of ['backend: deployed', 'worker: failed', 'frontend: skipped']) assert.ok(part.includes(line), line);
  }
});

test('deleteVariable ignores a variable that is already gone', () => {
  const calls = [];
  const gh = createGh({ exec: (c, a) => (calls.push(a), { status: 1, stderr: 'HTTP 404: Not Found' }) });
  gh.deleteVariable('acme/web', 'DOKPLOY_APPS');
  assert.deepEqual(calls[0], ['variable', 'delete', 'DOKPLOY_APPS', '--repo', 'acme/web']);
});

// --- init / doctor --------------------------------------------------------
const ENV = {
  DOKPLOY_URL: 'https://d.example.test', DOKPLOY_API_KEY: 'KEY-123', DOKPLOY_PROJECT: 'stage', DOKPLOY_APP: 'backend, frontend,',
  HEALTH_URL_BACKEND: 'https://api.example.test/health', HEALTH_URL_FRONTEND: 'none',
};
const IDS = { backend: 'B1', frontend: 'F1' };

function setup({ flags = { yes: true }, env = ENV, existing = {}, files = {}, answers } = {}) {
  const cwd = makeRepo({ 'backend/package.json': '{}', 'web/package.json': '{}', ...files });
  const calls = [];
  const gh = {
    assertReady: () => ({ repo: 'acme/web' }),
    variableValues: () => existing,
    setSecret: (_r, n, v) => calls.push(['secret', n, v]),
    setVariable: (_r, n, v) => calls.push(['var', n, v]),
    deleteSecret: (_r, n) => calls.push(['delete secret', n]),
    deleteVariable: (_r, n) => calls.push(['delete var', n]),
  };
  const o = { out: '', err: '' };
  const prompt = answers && (async (q, opts = {}) => {
    const hit = answers.find(([re]) => re.test(q));
    return hit ? hit[1] : (opts.default ?? '');
  });
  const ctx = {
    positional: [], flags, cwd, env,
    io: { out: (s) => (o.out += s), err: (s) => (o.err += s), prompt },
    deps: { gh, createClient: () => ({ getApplicationId: async (_p, a) => IDS[a] ?? null, listApps: async () => [] }) },
  };
  const saved = () => JSON.parse(calls.find((c) => c[1] === 'DOKPLOY_APPS')[2]);
  return { cwd, calls, o, ctx, saved };
}

test('init with a comma list saves one entry per app and drops the single-app settings', async () => {
  const s = setup();
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.deepEqual(s.saved(), [
    { name: 'backend', id: 'B1', dir: 'backend', health: 'https://api.example.test/health' },
    { name: 'frontend', id: 'F1', dir: '.', health: '' },
  ]);
  assert.ok(s.calls.some((c) => c[0] === 'delete secret' && c[1] === 'DOKPLOY_APPLICATION_ID'));
  assert.ok(s.calls.some((c) => c[0] === 'delete var' && c[1] === 'HEALTH_URL'));
  assert.ok(!s.calls.some((c) => c[1] === 'HEALTH_URL' && c[0] === 'var'));
});

test('init asks each app for its folder and health URL', async () => {
  const s = setup({ flags: {}, env: {}, answers: [
    [/Dokploy URL/, 'https://d.example.test'], [/API key/, 'KEY-123'], [/project name/, 'stage'], [/application name/, 'backend,frontend'],
    [/^frontend: folder/, './web/'], [/^frontend: health/, 'https://web.example.test/'], [/^backend: health/, 'none'],
  ] });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.deepEqual(s.saved().map((a) => [a.dir, a.health]), [['backend', ''], ['web', 'https://web.example.test/']]);
});

test('a folder typed with Windows backslashes is saved in the form the Linux runner can open', async () => {
  const s = setup({ env: { ...ENV, APP_DIR_FRONTEND: '.\\apps\\web\\' }, files: { 'apps/web/package.json': '{}' } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.equal(s.saved()[1].dir, 'apps/web');
});

test('a re-run keeps the saved apps, folders and health URLs', async () => {
  const old = [{ name: 'backend', id: 'B1', dir: 'backend', health: '' }, { name: 'frontend', id: 'F1', dir: 'web', health: 'https://web.example.test/' }];
  const env = { DOKPLOY_URL: ENV.DOKPLOY_URL, DOKPLOY_API_KEY: 'KEY-123', DOKPLOY_PROJECT: 'stage' };
  const s = setup({ env, existing: { DOKPLOY_APPS: JSON.stringify(old) } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.deepEqual(s.saved(), old);
});

test('init writes and sets nothing when any app is wrong', async () => {
  const cases = [
    [{ ...ENV, DOKPLOY_APP: 'backend,nope', HEALTH_URL_NOPE: 'none' }, /not found: stage\/nope/],
    [{ ...ENV, DOKPLOY_APP: 'backend,Backend' }, /twice/],
    [{ ...ENV, APP_DIR_BACKEND: 'missing' }, /folder "missing"/],
    [{ ...ENV, APP_DIR_BACKEND: '..' }, /folder/],
    [{ ...ENV, HEALTH_URL_BACKEND: 'nope' }, /health URL/],
  ];
  for (const [env, re] of cases) {
    const s = setup({ env });
    assert.equal(await init(s.ctx), 1);
    assert.match(s.o.err, re);
    assert.deepEqual(s.calls, []);
    assert.ok(!existsSync(join(s.cwd, '.dokstage')));
  }
});

// a client where frontend exists in two environments, so init has to ask which one
function twoEnvironments(ids) {
  return () => ({
    listApps: async () => Object.values(ids).flatMap((byEnv) => Object.entries(byEnv).map(([environment, applicationId]) => ({ environment, applicationId }))),
    getApplicationId: async (_p, name, environment) => {
      const found = ids[name] ?? {};
      if (environment) return found[environment] ?? null;
      if (Object.keys(found).length > 1) throw new Error(`Application "${name}" exists in more than one environment`);
      return Object.values(found)[0] ?? null;
    },
  });
}
const ANSWERS = [
  [/Dokploy URL/, 'https://d.example.test'], [/API key/, 'KEY-123'], [/project name/, 'stage'], [/application name/, 'backend,frontend'],
  [/health URL/, 'none'], [/Environment/, 'staging'],
];

test('the environment chosen for one app applies to the apps looked up before it', async () => {
  const onlyProd = setup({ flags: {}, env: {}, answers: ANSWERS });
  onlyProd.ctx.deps.createClient = twoEnvironments({ backend: { production: 'PB' }, frontend: { production: 'PF', staging: 'SF' } });
  assert.equal(await init(onlyProd.ctx), 1);
  assert.match(onlyProd.o.err, /not found: stage\/backend/);
  assert.deepEqual(onlyProd.calls, []);
  const both = setup({ flags: {}, env: {}, answers: ANSWERS });
  both.ctx.deps.createClient = twoEnvironments({ backend: { staging: 'SB' }, frontend: { production: 'PF', staging: 'SF' } });
  assert.equal(await init(both.ctx), 0, both.o.err);
  assert.deepEqual(both.saved().map((a) => a.id), ['SB', 'SF']);
});

test('no app loses its health check by omission: a URL or "none" is required', async () => {
  const { HEALTH_URL_FRONTEND, ...env } = ENV;
  const scripted = setup({ env: { ...env, HEALTH_URL: 'https://old.example.test/' } });
  assert.equal(await init(scripted.ctx), 1);
  assert.match(scripted.o.err, /"none".*HEALTH_URL_FRONTEND/);
  assert.deepEqual(scripted.calls, []);
  const typed = setup({ flags: {}, env: {}, answers: [...ANSWERS.filter(([re]) => !re.test('health URL')), [/health URL/, '']] });
  assert.equal(await init(typed.ctx), 1);
  assert.match(typed.o.err, /none/);
});

test('a folder is saved with the spelling it has on disk, whatever case was typed or the app uses', async () => {
  const s = setup({ env: { ...ENV, APP_DIR_BACKEND: 'BackEnd' }, files: { 'Frontend/package.json': '{}' } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.deepEqual(s.saved().map((a) => a.dir), ['backend', 'Frontend']);
});

test('a comma that is part of an app name can be escaped', async () => {
  const s = setup({ env: { ...ENV, DOKPLOY_APP: 'web\\, api', HEALTH_URL: 'https://api.example.test/' } });
  const asked = [];
  s.ctx.deps.createClient = () => ({ getApplicationId: async (_p, a) => (asked.push(a), 'ID-1'), listApps: async () => [] });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.deepEqual(asked, ['web, api']);
});

test('--yes refuses two apps that would read the same environment variables', async () => {
  const s = setup({ env: { ...ENV, DOKPLOY_APP: 'api-v1,api_v1', HEALTH_URL_API_V1: 'none' } });
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /api-v1.*api_v1|api_v1.*api-v1/);
});

test('init refuses a list while the installed workflow would ignore it', async () => {
  const files = { '.github/workflows/dokstage-staging.yml': 'name: old\n' };
  const s = setup({ files });
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /dokstage upgrade/);
  assert.deepEqual(s.calls, []);
  const forced = setup({ files, flags: { yes: true, force: true } });
  assert.equal(await init(forced.ctx), 0, forced.o.err);
});

test('going back to one app removes the list so it cannot override', async () => {
  const s = setup({ env: { ...ENV, DOKPLOY_APP: 'backend', HEALTH_URL: 'https://api.example.test/' }, existing: { DOKPLOY_APPS: LIST } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.ok(s.calls.some((c) => c[0] === 'delete var' && c[1] === 'DOKPLOY_APPS'));
});

test('doctor checks every listed app and does not ask for the single-app settings', async () => {
  const cwd = makeRepo({ '.dokstage/VERSION': CLI_VERSION, '.github/workflows/dokstage-staging.yml': 'DOKPLOY_APPS' });
  const gh = {
    assertReady: () => ({ repo: 'acme/web' }),
    listSecrets: () => ['DOKPLOY_URL', 'DOKPLOY_API_KEY'],
    listVariables: () => ['STAGING_BRANCH', 'DOKPLOY_APPS'],
    getVariable: () => LIST,
  };
  const createClient = () => ({ listApps: async () => [{ applicationId: 'B1' }, { applicationId: 'F1' }] });
  const exec = () => ({ status: 0, stdout: '', stderr: '' });
  const checks = await runChecks({ cwd, env: { DOKPLOY_URL: 'https://d.example.test', DOKPLOY_API_KEY: 'k' }, deps: { gh, createClient, exec } });
  assert.deepEqual(checks.filter((c) => !c.ok).map((c) => c.name), ['Dokploy application worker']);
});

// --- lint, typecheck, build -----------------------------------------------
const script = fileURLToPath(new URL('../templates/runtime/lint-build.sh', import.meta.url));

function lintBuild(files, apps, { symlinked = false, executable = [] } = {}) {
  const dir = makeRepo({ ...files, 'fake/log': '' });
  for (const tool of ['npm', 'npx', 'corepack']) {
    writeFileSync(join(dir, 'fake', tool), `#!/bin/sh\necho "$(basename "$PWD") ${tool} $*" >> "${dir}/fake/log"\n`);
    chmodSync(join(dir, 'fake', tool), 0o755);
  }
  // `python3 -m venv <dir>` has to leave a pip and a ruff behind
  writeFileSync(join(dir, 'fake/python3'), `#!/bin/sh\nmkdir -p "$3/bin"\nfor t in pip ruff; do printf '#!/bin/sh\\n' > "$3/bin/$t"; chmod +x "$3/bin/$t"; done\n`);
  chmodSync(join(dir, 'fake/python3'), 0o755);
  const env = { PATH: `${join(dir, 'fake')}:${process.env.PATH}`, OXLINT_VERSION: '1', RUFF_VERSION: '1', RUNNER_TEMP: dir, DOKPLOY_APPS: JSON.stringify(apps.map((d, i) => ({ name: `a${i}`, id: `${i}`, dir: d }))) };
  for (const f of executable) chmodSync(join(dir, f), 0o755);
  let run = script;
  if (symlinked) {
    symlinkSync(fileURLToPath(new URL('../templates/runtime', import.meta.url)), join(dir, 'linked'));
    run = join(dir, 'linked/lint-build.sh');
  }
  const r = spawnSync('bash', [run], { cwd: dir, encoding: 'utf8', env });
  return { status: r.status, out: r.stdout + r.stderr, log: readFileSync(join(dir, 'fake/log'), 'utf8') };
}
const pkg = (extra = {}) => JSON.stringify({ scripts: { build: 'x' }, ...extra });

test('lint and build run inside each app folder, not only at the repo root', () => {
  const r = lintBuild({ 'frontend/package.json': pkg(), 'frontend/package-lock.json': '{}', 'worker/package.json': pkg(), 'go/main.go': '' }, ['frontend', 'worker', 'go']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.log, /frontend npm ci/);
  assert.match(r.log, /frontend npm run build/);
  assert.match(r.log, /worker npm install/);
  assert.match(r.log, /worker npm run build/);
  assert.match(r.out, /::warning::go: /);
});

test('a workspace member is built without a second install', () => {
  const r = lintBuild({ 'package.json': pkg({ workspaces: ['web'] }), 'web/package.json': pkg() }, ['web']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.log, /web npm run build/);
  assert.doesNotMatch(r.log, /web npm (ci|install)/);
});

test('a pnpm-workspace.yaml that only holds settings does not stop an app folder from being installed', () => {
  const r = lintBuild({ 'package.json': pkg(), 'pnpm-workspace.yaml': 'onlyBuiltDependencies: []\n', 'web/package.json': pkg() }, ['web']);
  assert.match(r.log, /web npm install/);
  const real = lintBuild({ 'package.json': pkg(), 'pnpm-lock.yaml': '', 'pnpm-workspace.yaml': 'packages:\n  - web\n', 'web/package.json': pkg() }, ['web']);
  assert.doesNotMatch(real.log, /web npm (ci|install)/);
});

test('app folders are still checked when the scripts are reached through a symlink', () => {
  const r = lintBuild({ 'web/package.json': pkg() }, ['web'], { symlinked: true });
  assert.equal(r.status, 0, r.out);
  assert.match(r.log, /web npm run build/);
});

test('a folder outside the root workspace is installed even without its own lockfile', () => {
  const files = { 'package.json': pkg({ workspaces: ['packages/*'] }), 'backend/package.json': pkg(), 'packages/api/package.json': pkg() };
  const r = lintBuild(files, ['backend', 'packages/api']);
  assert.match(r.log, /backend npm install/);
  assert.doesNotMatch(r.log, /api npm (ci|install)/);
});

test('under a Python root, a folder with no Python in it still gets the warning', () => {
  const r = lintBuild({ 'requirements.txt': '', 'go-service/main.go': '', 'jobs/run.py': '' }, ['go-service', 'jobs']);
  assert.match(r.out, /::warning::go-service: /);
  assert.doesNotMatch(r.out, /::warning::jobs: /);
});

test('a missing app folder fails the stage', () => {
  assert.notEqual(lintBuild({}, ['gone']).status, 0);
});

test('the workflow hands the app list to every stage that needs it', () => {
  const wf = readFileSync(new URL('../templates/workflow/dokstage-staging.yml', import.meta.url), 'utf8');
  for (const name of ['Config check', 'Lint, typecheck and build', 'Dokploy deploy', 'Health check']) {
    const step = wf.split(`- name: ${name}\n`)[1].split('- name:')[0];
    assert.ok(step.includes('DOKPLOY_APPS: ${{ vars.DOKPLOY_APPS }}'), name);
  }
});

// --- review round 1 -------------------------------------------------------
test('pnpm and npm workspace patterns are recognised in every common form', () => {
  const member = (files, dir) => isWorkspaceMember(makeRepo({ 'package.json': '{}', ...files }), dir);
  const yaml = (text) => ({ 'pnpm-workspace.yaml': text, 'pnpm-lock.yaml': '' });
  for (const text of [
    "packages:\n  - 'apps/{web,api}'\n",
    "packages: [\n  'apps/web',\n  'apps/api'\n]\n",
    "# top\r\npackages:\r\n# why\r\n  - apps/*\r\n",
    'packages:\n- "apps/**"\n- "!apps/old"\ncatalog:\n  - nope\n',
  ]) {
    assert.equal(member(yaml(text), 'apps/api'), true, JSON.stringify(text));
    assert.equal(member(yaml(text), 'backend'), false, JSON.stringify(text));
  }
  assert.equal(member({ 'package.json': '{"workspaces":{"packages":["apps/{web,api}"]}}' }, 'apps/web'), true);
});

test('apps found in different Dokploy environments are refused', async () => {
  const s = setup();
  s.ctx.deps.createClient = twoEnvironments({ backend: { staging: 'SB' }, frontend: { production: 'PF' } });
  assert.equal(await init(s.ctx), 1);
  assert.match(s.o.err, /different Dokploy environments.*backend: staging.*frontend: production/);
  assert.deepEqual(s.calls, []);
});

test('a dry run names the settings a real run would delete', async () => {
  const many = setup({ flags: { yes: true, 'dry-run': true } });
  assert.equal(await init(many.ctx), 0, many.o.err);
  assert.match(many.o.out, /removes: DOKPLOY_APPLICATION_ID, HEALTH_URL/);
  const one = setup({ flags: { yes: true, 'dry-run': true }, env: { ...ENV, DOKPLOY_APP: 'backend', HEALTH_URL: 'https://a.example.test/' }, existing: { DOKPLOY_APPS: LIST } });
  assert.equal(await init(one.ctx), 0, one.o.err);
  assert.match(one.o.out, /removes: DOKPLOY_APPS/);
  assert.deepEqual([...many.calls, ...one.calls], []);
});

test('when a comma splits what may be one name, the error says how to escape it', async () => {
  for (const env of [{ ...ENV, DOKPLOY_APP: 'Web, Staging' }, { ...ENV, DOKPLOY_APP: 'Web, Staging', HEALTH_URL_WEB: 'none', HEALTH_URL_STAGING: 'none' }]) {
    const s = setup({ env });
    assert.equal(await init(s.ctx), 1);
    assert.ok(s.o.err.includes('Web\\, Staging'), s.o.err);
  }
});

test('an empty APP_DIR_ or HEALTH_URL_ variable does not erase the saved value', async () => {
  const old = [{ name: 'backend', id: 'B1', dir: 'backend', health: 'https://api.example.test/h' }, { name: 'frontend', id: 'F1', dir: 'web', health: '' }];
  const s = setup({ env: { ...ENV, APP_DIR_BACKEND: '', HEALTH_URL_BACKEND: '', HEALTH_URL_FRONTEND: '' }, existing: { DOKPLOY_APPS: JSON.stringify(old) } });
  assert.equal(await init(s.ctx), 0, s.o.err);
  assert.deepEqual(s.saved(), old);
});

// --- review round 2 -------------------------------------------------------
test('in a pnpm repo a package.json "workspaces" field does not count, as pnpm ignores it', () => {
  const dir = makeRepo({ 'package.json': '{"workspaces":["apps/*"]}', 'pnpm-lock.yaml': '' });
  assert.equal(isWorkspaceMember(dir, 'apps/web'), false);
});

test('a pnpm app outside the root workspace is installed on its own', () => {
  const files = { 'package.json': pkg(), 'pnpm-lock.yaml': '', 'pnpm-workspace.yaml': 'packages:\n  - lib\n', 'web/package.json': pkg(), 'web/pnpm-lock.yaml': '' };
  assert.match(lintBuild(files, ['web']).log, /web corepack pnpm install --ignore-workspace --frozen-lockfile/);
});

test('a workspace member is never reinstalled, even with a left-over lockfile of its own', () => {
  const files = { 'package.json': pkg({ workspaces: ['a', 'b'] }), 'a/package.json': pkg(), 'a/package-lock.json': '{}', 'b/package.json': pkg() };
  const r = lintBuild(files, ['a', 'b']);
  assert.doesNotMatch(r.log, /^[ab] npm (ci|install)/m);
});

test('the root tsc is borrowed only by workspace members', () => {
  const tsc = '#!/bin/sh\necho root-tsc-ran\n';
  const files = { 'package.json': pkg({ workspaces: ['member'] }), 'node_modules/.bin/tsc': tsc, 'member/package.json': pkg(), 'member/tsconfig.json': '{}', 'legacy/package.json': pkg(), 'legacy/tsconfig.json': '{}' };
  const r = lintBuild(files, ['member', 'legacy'], { executable: ['node_modules/.bin/tsc'] });
  const [, afterMember, afterLegacy] = r.out.split('== ');
  assert.match(afterMember, /root-tsc-ran/);
  assert.doesNotMatch(afterLegacy, /root-tsc-ran/);
  assert.match(afterLegacy, /typescript is not installed/);
});

test('apps set to "." in a repo with nothing to check at the root get a warning', () => {
  const r = lintBuild({ 'apps/web/package.json': pkg() }, ['.']);
  assert.match(r.out, /::warning::.*whole repo/);
});

test('doctor does not fall back to the single-app check when the list is broken', async () => {
  const cwd = makeRepo({ '.dokstage/VERSION': CLI_VERSION, '.github/workflows/dokstage-staging.yml': 'DOKPLOY_APPS' });
  const gh = { assertReady: () => ({ repo: 'acme/web' }), listSecrets: () => [], listVariables: () => ['DOKPLOY_APPS'], getVariable: () => '[' };
  const createClient = () => ({ listApps: async () => [{ applicationId: 'B1' }] });
  const checks = await runChecks({ cwd, env: { DOKPLOY_URL: 'https://d.example.test', DOKPLOY_API_KEY: 'k', DOKPLOY_APPLICATION_ID: 'B1' }, deps: { gh, createClient, exec: () => ({ status: 0, stdout: '', stderr: '' }) } });
  assert.ok(!checks.some((c) => c.name === 'Dokploy application id'));
});

test('a half-written results file does not stop the email', async () => {
  const temp = makeRepo({ 'dokstage/apps.json': '[{"name":' });
  let sent = false;
  const fetchImpl = async () => ((sent = true), { ok: true, text: async () => '' });
  await runNotify({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'a@example.test', MAIL_TO: 'b@example.test', RUNNER_TEMP: temp, JOB_STATUS: 'cancelled' }, { fetchImpl, log: () => {} });
  assert.ok(sent);
});

test('the comma hint escapes a value that already has an escape only once', async () => {
  const s = setup({ env: { ...ENV, DOKPLOY_APP: 'a\\,b, c', HEALTH_URL_A_B: 'none', HEALTH_URL_C: 'none' } });
  assert.equal(await init(s.ctx), 1);
  assert.ok(s.o.err.includes('write it as "a\\,b\\, c"'), s.o.err);
});

// --- review round 3 -------------------------------------------------------
test('a hand-edited folder is tidied the same way init does, and an escape is still refused', () => {
  const one = (dir) => parseApps({ DOKPLOY_APPS: JSON.stringify([{ name: 'a', id: 'x', dir }]) })[0].dir;
  for (const dir of ['./apps/web', 'apps/web/', 'apps//web', 'apps/./web', '.\\apps\\web\\']) assert.equal(one(dir), 'apps/web', dir);
  assert.equal(one('./'), '.');
  for (const dir of ['/', '/etc', 'apps/../..', '\\\\server']) assert.throws(() => one(dir), /folder/, dir);
});

test('each health result is on record as soon as that app is checked', async () => {
  const { temp } = await deploy({});
  let during;
  const fetchImpl = async (url) => {
    if (url === APPS[2].health) during = results(temp).map((a) => a.health);
    return { ok: true };
  };
  await runHealth({ DOKPLOY_APPS: LIST, RUNNER_TEMP: temp }, { log: () => {}, fetchImpl, attempts: 1 });
  assert.equal(during[0], 'healthy');
});

test('doctor does not ask a several-apps repo for DOKPLOY_APPLICATION_ID', async () => {
  const cwd = makeRepo({ '.dokstage/VERSION': CLI_VERSION, '.github/workflows/dokstage-staging.yml': 'DOKPLOY_APPS' });
  const gh = { assertReady: () => ({ repo: 'acme/web' }), listSecrets: () => [], listVariables: () => ['DOKPLOY_APPS'], getVariable: () => LIST };
  const checks = await runChecks({ cwd, env: {}, deps: { gh, exec: () => ({ status: 0, stdout: '', stderr: '' }) } });
  const skipped = checks.find((c) => c.name === 'Dokploy check');
  assert.ok(skipped && !skipped.detail.includes('DOKPLOY_APPLICATION_ID'), skipped?.detail);
});
