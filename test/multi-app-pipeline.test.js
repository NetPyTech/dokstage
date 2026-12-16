// Runs the installed pipeline the way the runner does: real `init`, the generated workflow's own `run:` lines and
// `env:` wiring, the vendored scripts as separate processes, and a fake Dokploy over real HTTP.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import init from '../src/commands/init.js';
import { runNotify } from '../templates/runtime/notify.mjs';
import { makeRepo } from './helpers.js';

async function fakeDokploy() {
  const state = { deployed: [], status: {} };
  const apps = ['backend', 'worker', 'frontend'];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const send = (body) => res.end(JSON.stringify(body));
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (url.pathname === '/api/project.all') return send([{ name: 'stage', environments: [{ name: 'production', applications: apps.map((name) => ({ name, applicationId: `id-${name}` })) }] }]);
      if (url.pathname === '/api/application.deploy') {
        state.deployed.push(JSON.parse(body).applicationId);
        return send(true);
      }
      if (url.pathname === '/api/deployment.all') {
        const id = url.searchParams.get('applicationId');
        return send(state.deployed.includes(id) ? [{ deploymentId: `d-${id}`, status: state.status[id] ?? 'done' }] : []);
      }
      return send({ ok: true });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, url: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

async function install(dokploy, extraEnv) {
  const pkg = (name) => JSON.stringify({ name, version: '1.0.0', scripts: { lint: `echo lint-${name}`, build: `echo build-${name}` } });
  const cwd = makeRepo({ 'backend/package.json': pkg('backend'), 'worker/package.json': pkg('worker'), 'frontend/package.json': pkg('frontend') });
  const store = { secrets: {}, vars: {} };
  const gh = {
    assertReady: () => ({ repo: 'acme/web' }),
    variableValues: () => ({}),
    setSecret: (_r, n, v) => (store.secrets[n] = v),
    setVariable: (_r, n, v) => (store.vars[n] = v),
    deleteSecret: (_r, n) => delete store.secrets[n],
    deleteVariable: (_r, n) => delete store.vars[n],
  };
  let err = '';
  const env = { DOKPLOY_URL: dokploy.url, DOKPLOY_API_KEY: 'test-key-123456', DOKPLOY_PROJECT: 'stage', STAGING_BRANCH: 'staging', ...extraEnv };
  const code = await init({ positional: [], flags: { yes: true }, cwd, env, io: { out: () => {}, err: (s) => (err += s) }, deps: { gh } });
  assert.equal(code, 0, err);
  const run = { cwd, store, temp: makeRepo() };
  // the workflow's own copy step: every later step runs the scripts from $RUNNER_TEMP/dokstage-runtime
  assert.equal((await step(run, COPY)).code, 0);
  return run;
}

const COPY = 'Copy the Dokstage scripts out of the workspace';

// Runs one workflow step: its env block filled from the saved settings, then its run lines.
function step({ cwd, store, temp }, name, extra = {}) {
  const block = readFileSync(join(cwd, '.github/workflows/dokstage-staging.yml'), 'utf8').split(`- name: ${name}\n`)[1].split('\n      - name:')[0];
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, RUNNER_TEMP: temp, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false', OXLINT_VERSION: '1', RUFF_VERSION: '1', ...extra };
  for (const [, key, kind, ref] of block.matchAll(/^ {10}(\w+): \$\{\{ (secrets|vars)\.(\w+) \}\}$/gm)) env[key] = store[kind === 'secrets' ? 'secrets' : 'vars'][ref] ?? '';
  const script = block.split('run: |\n')[1].split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  assert.ok(script, `${name} has no command`);
  return new Promise((resolve) => {
    const child = spawn('bash', ['-eo', 'pipefail', '-c', script], { cwd, env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}

async function email(run, status) {
  let text;
  const fetchImpl = async (_u, o) => {
    text = JSON.parse(o.body).text;
    return { ok: true, text: async () => '' };
  };
  await runNotify({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'a@example.test', MAIL_TO: 'b@example.test', RUNNER_TEMP: run.temp, JOB_STATUS: status, GITHUB_WORKSPACE: run.cwd }, { fetchImpl, log: () => {} });
  return text;
}

const several = (url) => ({ DOKPLOY_APP: 'backend,worker,frontend', HEALTH_URL_BACKEND: `${url}/h`, HEALTH_URL_WORKER: 'none', HEALTH_URL_FRONTEND: `${url}/h` });

test('several apps: every stage runs from the installed files, in order, and the email lists them', async () => {
  const dokploy = await fakeDokploy();
  try {
    const run = await install(dokploy, several(dokploy.url));
    for (const name of ['Config check', 'Lint, typecheck and build', 'Dokploy deploy', 'Health check']) {
      const r = await step(run, name);
      assert.equal(r.code, 0, `${name}\n${r.out}`);
      if (name.startsWith('Lint')) for (const app of ['backend', 'worker', 'frontend']) assert.match(r.out, new RegExp(`^build-${app}$`, 'm'), r.out);
    }
    assert.deepEqual(dokploy.state.deployed, ['id-backend', 'id-worker', 'id-frontend']);
    const text = await email(run, 'success');
    for (const line of ['backend: deployed, healthy', 'worker: deployed', 'frontend: deployed, healthy']) assert.ok(text.includes(line), text);
  } finally {
    dokploy.close();
  }
});

test('several apps: a failed deploy fails the job, stops the rest and names each outcome', async () => {
  const dokploy = await fakeDokploy();
  dokploy.state.status['id-worker'] = 'error';
  try {
    const run = await install(dokploy, several(dokploy.url));
    assert.equal((await step(run, 'Config check')).code, 0);
    assert.equal((await step(run, 'Dokploy deploy')).code, 1);
    assert.deepEqual(dokploy.state.deployed, ['id-backend', 'id-worker']);
    const text = await email(run, 'failure');
    for (const line of ['backend: deployed', 'worker: failed', 'frontend: skipped', 'Failed stage: Dokploy deploy']) assert.ok(text.includes(line), text);
  } finally {
    dokploy.close();
  }
});

test('one app: the same steps still deploy exactly that app, with no app list in the email', async () => {
  const dokploy = await fakeDokploy();
  try {
    const run = await install(dokploy, { DOKPLOY_APP: 'backend', HEALTH_URL: `${dokploy.url}/h` });
    assert.equal(run.store.vars.DOKPLOY_APPS, undefined);
    for (const name of ['Config check', 'Dokploy deploy', 'Health check']) {
      const r = await step(run, name);
      assert.equal(r.code, 0, `${name}\n${r.out}`);
    }
    assert.deepEqual(dokploy.state.deployed, ['id-backend']);
    assert.ok(!(await email(run, 'success')).includes('Apps:'));
  } finally {
    dokploy.close();
  }
});

// Runs every step of the installed workflow the way GitHub does: a step with `!cancelled()` runs even after a failure,
// any other step only while nothing has failed; Notify is checked separately. `docker` is a stand-in for the scanners.
async function job(run, dockerScript) {
  const bin = makeRepo({ docker: `#!/bin/sh\n${dockerScript}\nexit 0\n` });
  chmodSync(join(bin, 'docker'), 0o755);
  const wf = readFileSync(join(run.cwd, '.github/workflows/dokstage-staging.yml'), 'utf8').split('\n  staging:')[1];
  let failed = false;
  const ran = [];
  for (const block of wf.split('\n      - name: ').slice(1)) {
    const name = block.split('\n')[0];
    if (name === 'Notify') continue;
    if (failed && !block.includes('!cancelled()')) continue;
    const r = await step(run, name, { PATH: `${bin}:${process.env.PATH}`, DOKSTAGE_SECRETS: JSON.stringify(run.store.secrets) });
    ran.push(name.replace(/"/g, ''));
    if (r.code !== 0) failed = true;
  }
  return { failed, ran };
}

const migration = 'name: Migrate\nphase: pre-deploy\nsecrets: [DOKPLOY_URL]\nrun: |\n  echo migrated >> migrated.log\n';
function addSteps(cwd, unit) {
  writeFileSync(join(cwd, '.dokstage/steps/unit.yml'), `name: Unit\nphase: test\nrun: |\n  ${unit}\n`);
  writeFileSync(join(cwd, '.dokstage/steps/migrate.yml'), migration);
}

test('a failing scan, lint and test are all reported, and nothing is migrated or deployed', async () => {
  const dokploy = await fakeDokploy();
  try {
    const run = await install(dokploy, several(dokploy.url));
    writeFileSync(join(run.cwd, 'backend/package.json'), JSON.stringify({ name: 'backend', version: '1.0.0', scripts: { lint: 'echo LINT-BROKE && false' } }));
    addSteps(run.cwd, 'echo TEST-BROKE; false');
    const { failed, ran } = await job(run, 'case "$*" in *"scan source"*) echo OSV-FINDING; exit 1;; esac');
    assert.equal(failed, true);
    assert.ok(ran.includes('Steps after lint and build') && ran.includes('Workflow security'), ran.join(', '));
    assert.ok(!ran.includes('Steps after all checks') && !ran.includes('Dokploy deploy') && !ran.includes('Health check'), ran.join(', '));
    assert.deepEqual(dokploy.state.deployed, []);
    assert.equal(existsSync(join(run.cwd, 'migrated.log')), false);
    const text = await email(run, 'failure');
    for (const line of ['3 stages failed', '✕ Dependency scan (OSV-Scanner)', '✓ Workflow security (zizmor)', '✕ Lint, typecheck and build', '✕ Unit', '– Migrate (not run)', '– Dokploy deploy (not run)', 'OSV-FINDING', 'LINT-BROKE', 'TEST-BROKE']) assert.ok(text.includes(line), `${line}\n${text}`);
  } finally {
    dokploy.close();
  }
});

test('when everything passes, the migration runs once and the apps are deployed', async () => {
  const dokploy = await fakeDokploy();
  try {
    const run = await install(dokploy, several(dokploy.url));
    addSteps(run.cwd, 'echo ok');
    const { failed, ran } = await job(run, '');
    assert.equal(failed, false, ran.join(', '));
    assert.equal(readFileSync(join(run.cwd, 'migrated.log'), 'utf8'), 'migrated\n');
    assert.equal(dokploy.state.deployed.length, 3);
    const text = await email(run, 'success');
    for (const line of ['✓ Unit', '✓ Migrate', '✓ Dokploy deploy', '✓ Health check']) assert.ok(text.includes(line), text);
  } finally {
    dokploy.close();
  }
});
