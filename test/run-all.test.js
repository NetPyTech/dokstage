// Every check runs and is reported; deploy only if all passed; custom steps can be placed and moved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runStage, readStages } from '../templates/runtime/stage.mjs';
import { loadSteps, runSlot, pipelinePlan, POSITIONS } from '../templates/runtime/steps.mjs';
import { main as runSteps } from '../templates/runtime/run-steps.mjs';
import { runConfigCheck } from '../templates/runtime/config-check.mjs';
import { runNotify } from '../templates/runtime/notify.mjs';
import { main } from '../src/cli.js';
import { buildBundle } from '../src/lib/templates.js';
import { makeRepo } from './helpers.js';

const runtime = (f) => fileURLToPath(new URL(`../templates/runtime/${f}`, import.meta.url));
const yml = (phase, extra = '', run = 'true') => `phase: ${phase}\n${extra}run: |\n  ${run}\n`;
const stepsRepo = (files) => makeRepo(Object.fromEntries(Object.entries(files).map(([k, v]) => [`.dokstage/steps/${k}`, v])));
const load = (files) => loadSteps(join(stepsRepo(files), '.dokstage/steps'));
const quiet = { quiet: true };
const workflow = () => buildBundle()[0].content;

test('a scanner finding always fails, and a crashed scanner says it is not a scan result', async () => {
  const tempDir = makeRepo();
  assert.equal(await runStage('scan', 'bash', ['-c', 'exit 1'], { tempDir, scan: true, ...quiet }), 1);
  assert.equal(await runStage('trivy', 'bash', ['-c', 'exit 1'], { tempDir, scan: true, findingsExit: 3, ...quiet }), 1);
  assert.equal(await runStage('osv', 'bash', ['-c', 'exit 128'], { tempDir, scan: true, okExit: [128], ...quiet }), 0);
  const [scan, trivy, osv] = readStages(tempDir);
  assert.doesNotMatch(scan.log, /failed to run/);
  assert.match(trivy.log, /failed to run/);
  assert.equal(osv.status, 'passed');
});

test('every stage keeps its own record; two commands under one name merge and a failure sticks; secrets are hidden', async () => {
  const tempDir = makeRepo();
  await runStage('a', 'bash', ['-c', 'echo first-part; exit 1'], { tempDir, ...quiet });
  await runStage('a', 'bash', ['-c', 'echo second-part'], { tempDir, ...quiet });
  await runStage('b', 'bash', ['-c', 'echo token-abcdef123; exit 2'], { tempDir, redact: ['token-abcdef123'], ...quiet });
  const all = readStages(tempDir);
  assert.deepEqual(all.map((s) => [s.name, s.status]), [['a', 'failed'], ['b', 'failed']]);
  assert.match(all[0].log, /first-part[\s\S]*second-part/);
  assert.doesNotMatch(all[1].log, /token-abcdef123/);
});

test('steps are ordered by position, and after: <step> chains right behind that step', () => {
  const list = load({
    'a-post.yml': yml('post-deploy'),
    'b-migrate.yml': yml('pre-deploy'),
    'c-unit.yml': yml('test'),
    'd-early.yml': yml('test', 'after: config-check\n'),
    'e-chained.yml': yml('test', 'after: d-early\n'),
    'f-smoke.yml': yml('post-deploy', 'after: deploy\n'),
  });
  assert.deepEqual(list.map((s) => [s.id, s.slot]), [
    ['d-early', 'config-check'], ['e-chained', 'config-check'], ['c-unit', 'lint-build'],
    ['b-migrate', 'checks'], ['f-smoke', 'deploy'], ['a-post', 'health-check'],
  ]);
});

test('a bad position, a cycle or required: false is an error that names the file', () => {
  assert.throws(() => load({ 'a.yml': yml('test', 'after: nowhere\n') }), /a\.yml:2: .*nowhere/);
  assert.throws(() => load({ 'a.yml': yml('pre-deploy', 'after: lint-build\n') }), /a\.yml:2: /);
  assert.throws(() => load({ 'a.yml': yml('test', 'after: b\n'), 'b.yml': yml('pre-deploy') }), /a\.yml:2: /);
  assert.throws(() => load({ 'a.yml': yml('test', 'after: b\n'), 'b.yml': yml('test', 'after: a\n') }), /circle/);
  assert.throws(() => load({ 'a.yml': yml('test', 'required: false\n') }), /a\.yml:2: .*every step must pass/);
  assert.equal(load({ 'a.yml': yml('test', 'required: true\n') }).length, 1);
});

test('a step file named like a position does not loop', () => {
  assert.deepEqual(load({ 'deploy.yml': yml('post-deploy', 'after: deploy\n') }).map((s) => s.id), ['deploy']);
});

test('a failed test step does not hide the next one; a failed migration stops the ones after it', async () => {
  const run = async (step) => (step.id.startsWith('bad') ? 1 : 0);
  const checks = load({ 'bad.yml': yml('test'), 'good.yml': yml('test') });
  const a = await runSlot({ steps: checks, slot: 'lint-build', run });
  assert.deepEqual([a.ok, a.results.map((r) => r.status)], [false, ['failed', 'passed']]);
  const changes = load({ 'bad.yml': yml('pre-deploy'), 'good.yml': yml('pre-deploy') });
  const b = await runSlot({ steps: changes, slot: 'checks', run });
  assert.deepEqual([b.ok, b.results.map((r) => r.status)], [false, ['failed']]);
});

test('run-steps records each step under its own name and reports a missing secret', async () => {
  const cwd = stepsRepo({ 'one.yml': yml('test', 'name: One\n', 'echo from-one; exit 1'), 'two.yml': yml('test', 'name: Two\nsecrets: [NOPE]\n') });
  const temp = makeRepo();
  const code = await runSteps(['--after=lint-build', `--dir=${join(cwd, '.dokstage/steps')}`], { PATH: process.env.PATH, RUNNER_TEMP: temp });
  assert.equal(code, 1);
  const all = readStages(join(temp, 'dokstage'));
  assert.deepEqual(all.map((s) => [s.name, s.status]), [['One', 'failed'], ['Two', 'failed']]);
  assert.match(all[0].log, /from-one/);
  assert.match(all[1].log, /NOPE/);
  assert.equal(await runSteps(['--after=nowhere'], {}), 1);
});

test('the config check stops on a bad step file and no longer knows SCAN_MODE', () => {
  const env = { STAGING_BRANCH: 's', HEALTH_URL: 'https://h.test', DOKPLOY_URL: 'https://d.test', DOKPLOY_API_KEY: 'k', DOKPLOY_APPLICATION_ID: 'i', SCAN_MODE: 'anything' };
  const logs = [];
  const good = stepsRepo({ 'a.yml': yml('test') });
  assert.equal(runConfigCheck(env, (m) => logs.push(m), join(good, '.dokstage/steps')), 0, logs.join('\n'));
  const bad = stepsRepo({ 'a.yml': yml('test', 'required: false\n') });
  assert.equal(runConfigCheck(env, (m) => logs.push(m), join(bad, '.dokstage/steps')), 1);
  assert.match(logs.join('\n'), /a\.yml:2/);
});

test('lint-build reports every failure instead of stopping at the first', () => {
  const pkg = (name, lint, build) => JSON.stringify({ name, version: '1.0.0', scripts: { lint: `echo lint-${name} && ${lint}`, build: `echo build-${name} && ${build}` } });
  const cwd = makeRepo({ 'a/package.json': pkg('a', 'false', 'false'), 'b/package.json': pkg('b', 'true', 'true') });
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, OXLINT_VERSION: '1', RUFF_VERSION: '1', RUNNER_TEMP: makeRepo(),
    npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false',
    DOKPLOY_APPS: JSON.stringify([{ name: 'a', id: '1', dir: 'a', health: '' }, { name: 'b', id: '2', dir: 'b', health: '' }]),
  };
  const r = spawnSync('bash', [runtime('lint-build.sh')], { cwd, env, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  for (const line of ['lint-a', 'build-a', 'lint-b', 'build-b']) assert.match(r.stdout, new RegExp(`^${line}$`, 'm'), r.stdout);
  assert.match(r.stdout, /- a: lint\n\s*- a: build/);
});

test('workflow: checks run even after a failure; migrations, deploy and health check only after success', () => {
  const blocks = workflow().split('\n  staging:')[1].split('\n      - name: ').slice(1).map((b) => ({ name: b.split('\n')[0].replace(/"/g, ''), body: b }));
  const names = blocks.map((b) => b.name);
  const gate = names.indexOf('Steps after all checks');
  const runsAnyway = (b) => /if: \$\{\{ !cancelled\(\) && steps\.config\.outcome == 'success' \}\}/.test(b.body);
  assert.equal(blocks[0].name, 'Copy the Dokstage scripts out of the workspace');
  assert.match(blocks[0].body, /\n\s+if: always\(\)/, 'Notify reads only the copy, so it must exist even after setup-node fails or a cancel');
  assert.match(blocks[1].body, /id: config/);
  for (const b of blocks.slice(2, gate)) assert.ok(runsAnyway(b), b.name);
  for (const b of blocks.slice(gate, -1)) assert.doesNotMatch(b.body, /\n\s+if:/, b.name);
  assert.deepEqual(names.slice(gate), ['Steps after all checks', 'Dokploy deploy', 'Steps after deploy', 'Health check', 'Steps after health check', 'Notify']);
  assert.deepEqual([...workflow().matchAll(/run-steps\.mjs" --after=([\w-]+)/g)].map((m) => m[1]), POSITIONS.map((p) => p.id));
  assert.doesNotMatch(workflow(), /SCAN_MODE|--soft/);
  assert.deepEqual(blocks.filter((b) => /continue-on-error/.test(b.body)).map((b) => b.name), ['Semgrep report']);
});

test('the planned pipeline matches the stages in the workflow, in order', () => {
  const wf = workflow();
  const inWorkflow = [...wf.matchAll(/stage\.mjs" "([^"]+)"|run-steps\.mjs" --after=([\w-]+)/g)].map((m) => m[1] ?? `slot:${m[2]}`);
  const step = (slot) => ({ file: `${slot}.yml`, name: `slot:${slot}`, slot });
  const planned = pipelinePlan(POSITIONS.map((p) => step(p.id))).map((s) => s.name);
  assert.deepEqual(planned, [...new Set(inWorkflow)]);
});

test('the email lists every stage and step with its result and the output of each failure', async () => {
  const cwd = stepsRepo({ 'migrate.yml': yml('pre-deploy', 'name: Migrate\n'), 'unit.yml': yml('test', 'name: Unit\n') });
  const temp = makeRepo();
  const tempDir = join(temp, 'dokstage');
  await runStage('Config check', 'true', [], { tempDir, ...quiet });
  await runStage('SAST (Semgrep)', 'bash', ['-c', 'echo sast-finding; exit 1'], { tempDir, ...quiet });
  await runStage('Unit', 'bash', ['-c', 'echo unit-broke; exit 1'], { tempDir, id: 'step:unit.yml', ...quiet });
  let body;
  const fetchImpl = async (_u, o) => {
    body = JSON.parse(o.body);
    return { ok: true, text: async () => '' };
  };
  await runNotify({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'a@example.test', MAIL_TO: 'b@example.test', RUNNER_TEMP: temp, JOB_STATUS: 'failure', GITHUB_WORKSPACE: cwd }, { fetchImpl, log: () => {} });
  for (const line of ['✓ Config check', '✕ SAST (Semgrep)', '✕ Unit', '– Migrate (not run)', '– Dokploy deploy (not run)', 'sast-finding', 'unit-broke', '2 stages failed']) assert.ok(body.text.includes(line), `${line}\n${body.text}`);
  assert.match(body.html, /Migrate/);
  const attached = Buffer.from(body.attachments[0].content, 'base64').toString();
  assert.match(attached, /sast-finding[\s\S]*unit-broke/);
});

const cli = async (cwd, argv, answers = []) => {
  const o = { out: '', err: '' };
  const io = { out: (s) => (o.out += s), err: (s) => (o.err += s), prompt: async (_q, { default: def } = {}) => answers.shift() || def || '' };
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    o.code = await main(argv, io, { isTTY: answers.length > 0 });
  } finally {
    process.chdir(previous);
  }
  return o;
};
const repo = (files = {}) => makeRepo({ '.git/HEAD': 'ref: refs/heads/main\n', ...files });
const stepText = (cwd, name) => readFileSync(join(cwd, `.dokstage/steps/${name}.yml`), 'utf8');

test('add asks where to run the step and accepts a number, a position or a step name', async () => {
  const cwd = repo();
  const a = await cli(cwd, ['add', 'migrate'], ['']);
  assert.equal(a.code, 0, a.err);
  assert.match(stepText(cwd, 'migrate'), /^phase: pre-deploy\nafter: checks$/m);
  assert.match(a.out, /1\) after the config check/);
  const b = await cli(cwd, ['add', 'unit'], ['1']);
  assert.match(stepText(cwd, 'unit'), /^phase: test\nafter: config-check$/m, b.err);
  await cli(cwd, ['add', 'e2e'], ['unit']);
  assert.match(stepText(cwd, 'e2e'), /^phase: test\nafter: unit$/m);
  const bad = await cli(cwd, ['add', 'other', '--after=nowhere']);
  assert.equal(bad.code, 1);
  assert.equal(existsSync(join(cwd, '.dokstage/steps/other.yml')), false);
  assert.equal((await cli(cwd, ['add', 'checks'])).code, 1, 'a position name cannot be a step name');
  await cli(cwd, ['add', 'seed']);
  assert.match(stepText(cwd, 'seed'), /^phase: post-deploy\nafter: health-check$/m);
});

test('move changes where a step runs, warns when a deploy-time step moves among the checks, and never leaves a broken file', async () => {
  const cwd = repo({ '.dokstage/steps/migrate.yml': 'name: M\nphase: pre-deploy\nrun: |\n  echo m\n', '.dokstage/steps/next.yml': 'phase: pre-deploy\nafter: migrate\nrun: |\n  echo n\n' });
  const refused = await cli(cwd, ['move', 'migrate', '--after=lint-build']);
  assert.equal(refused.code, 1, 'a step that runs after it would be left in another phase');
  assert.match(stepText(cwd, 'migrate'), /phase: pre-deploy/);
  assert.equal((await cli(cwd, ['move', 'next', '--after=deploy'])).code, 0);
  assert.match(stepText(cwd, 'next'), /^phase: post-deploy\nafter: deploy$/m);
  const moved = await cli(cwd, ['move', 'migrate', '--after=lint-build']);
  assert.equal(moved.code, 0, moved.err);
  assert.match(stepText(cwd, 'migrate'), /^phase: test\nafter: lint-build$/m);
  assert.match(moved.err, /even when .*fail/);
  assert.equal((await cli(cwd, ['move', 'missing', '--after=deploy'])).code, 1);
  assert.equal((await cli(cwd, ['move', 'migrate'])).code, 1, 'no terminal and no --after');
});

test('add and move refuse to write after: for an installed pipeline that predates it', async () => {
  const cwd = repo({ '.dokstage/steps.mjs': "export const PHASES = [];\n", '.dokstage/steps/unit.yml': 'phase: test\nrun: |\n  x\n' });
  for (const argv of [['add', 'migrate'], ['move', 'unit', '--after=config-check']]) {
    const r = await cli(cwd, argv);
    assert.equal(r.code, 1);
    assert.match(r.err, /dokstage upgrade/);
  }
  assert.equal(stepText(cwd, 'unit'), 'phase: test\nrun: |\n  x\n');
});

test('steps shows the whole pipeline with your steps in place', async () => {
  const cwd = repo({ '.dokstage/steps/migrate.yml': yml('pre-deploy', 'name: Migrate\n') });
  const { out } = await cli(cwd, ['steps']);
  const at = (s) => out.indexOf(s);
  assert.ok(at('Lint, typecheck and build') < at('Migrate') && at('Migrate') < at('Dokploy deploy'), out);
});

test('every scanner runs inside the repo folder, so its ignore file is found', () => {
  for (const line of workflow().split('\n').filter((l) => l.includes('docker run') && !l.includes('trufflehog'))) assert.match(line, / -w \/(src|repo) /, line);
});

test('a half-written record (a job killed mid-write) does not stop the report', async () => {
  const tempDir = makeRepo();
  await runStage('a', 'true', [], { tempDir, ...quiet });
  appendFileSync(join(tempDir, 'stages.jsonl'), '{"id":"b","na');
  assert.deepEqual(readStages(tempDir).map((s) => s.name), ['a']);
});

test('move rewrites an after: line that ends the file without a newline', async () => {
  const cwd = repo({ '.dokstage/steps/unit.yml': 'phase: test\nrun: |\n  x\nafter: config-check' });
  const r = await cli(cwd, ['move', 'unit', '--after=secrets-scan']);
  assert.equal(r.code, 0, r.err);
  assert.match(stepText(cwd, 'unit'), /^after: secrets-scan$/m);
  assert.doesNotMatch(stepText(cwd, 'unit'), /config-check/);
});

test('a migration under any name waits for all checks; seed and smoke variants run after the deploy', async () => {
  const cwd = repo();
  for (const name of ['migrate-backend', 'db-migrate', 'api-migrations', 'seed-demo', 'smoke-api']) await cli(cwd, ['add', name]);
  for (const name of ['migrate-backend', 'db-migrate', 'api-migrations']) assert.match(stepText(cwd, name), /^phase: pre-deploy\nafter: checks$/m, name);
  for (const name of ['seed-demo', 'smoke-api']) assert.match(stepText(cwd, name), /^phase: post-deploy\nafter: health-check$/m, name);
});

// 0.2 wrote "phase: test" with no "after:" for names like migrate-api; such a step was skipped after a failure, now it would run.
test('a migration or seed step left in phase: test by 0.2 stops the run until it says where it belongs', async () => {
  for (const name of ['migrate-api', 'seed-demo', 'db-seed']) {
    assert.throws(() => load({ [`${name}.yml`]: yml('test') }), new RegExp(`${name}\\.yml:1: .*--after=checks`), name);
    assert.equal(load({ [`${name}.yml`]: yml('test', 'after: lint-build\n') }).length, 1, 'a deliberate place among the checks is kept');
  }
  assert.equal(load({ 'unit.yml': yml('test') }).length, 1);
  const cwd = repo({ '.dokstage/steps/migrate-api.yml': yml('test') });
  const moved = await cli(cwd, ['move', 'migrate-api', '--after=checks']);
  assert.equal(moved.code, 0, moved.err);
  assert.equal(load({ 'migrate-api.yml': stepText(cwd, 'migrate-api') })[0].slot, 'checks');
});

test('two files with one step name are refused, so nothing runs twice', async () => {
  assert.throws(() => load({ 'migrate.yaml': yml('pre-deploy'), 'migrate.yml': yml('pre-deploy') }), /two files are named "migrate"/);
  const cwd = repo({ '.dokstage/steps/migrate.yaml': yml('pre-deploy') });
  const added = await cli(cwd, ['add', 'migrate']);
  assert.equal(added.code, 1);
  assert.equal(existsSync(join(cwd, '.dokstage/steps/migrate.yml')), false);
});

const email = async ({ status = 'failure', records, running }) => {
  const temp = makeRepo(Object.fromEntries([
    ['dokstage/stages.jsonl', records.map((r) => JSON.stringify(r)).join('\n') + '\n'],
    ...(running ? [['dokstage/running-stage.txt', running]] : []),
  ]));
  let body;
  const fetchImpl = async (_u, o) => {
    body = JSON.parse(o.body);
    return { ok: true, text: async () => '' };
  };
  await runNotify({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'a@example.test', MAIL_TO: 'b@example.test', RUNNER_TEMP: temp, JOB_STATUS: status, GITHUB_WORKSPACE: makeRepo() }, { fetchImpl, log: () => {} });
  return body;
};
const record = (name, status, log = '') => ({ id: name, name, status, log });

test('a cancelled run names the stage that was running, and a half-run stage is not shown as passed', async () => {
  const gitleaks = 'Secrets scan (Gitleaks)';
  const body = await email({ status: 'cancelled', records: [record(gitleaks, 'passed'), record('SAST (Semgrep)', 'failed', 'x')], running: gitleaks });
  assert.match(body.text, /Stopped during: Secrets scan \(Gitleaks\)/);
  assert.ok(body.text.includes(`! ${gitleaks} (cancelled)`), body.text);
  assert.ok(body.text.includes('✕ SAST (Semgrep)'), body.text);
});

test('a very long log does not push an earlier failure out of the attachment', async () => {
  const body = await email({ records: [record('Dependency scan (OSV-Scanner)', 'failed', 'osv-finding'), record('SAST (Semgrep)', 'failed', `${'n'.repeat(6_000_000)}\nlast-line`)] });
  const attached = Buffer.from(body.attachments[0].content, 'base64').toString();
  for (const s of ['osv-finding', 'last-line', 'earlier output cut']) assert.ok(attached.includes(s), s);
});

test('a failed root install is not followed by lint and build noise from workspace apps', () => {
  const cwd = makeRepo({
    'package.json': JSON.stringify({ name: 'root', version: '1.0.0', workspaces: ['web'] }),
    'package-lock.json': '{ not json',
    'web/package.json': JSON.stringify({ name: 'web', version: '1.0.0', scripts: { lint: 'echo lint-web', build: 'echo build-web' } }),
  });
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, OXLINT_VERSION: '1', RUFF_VERSION: '1', RUNNER_TEMP: makeRepo(), npm_config_offline: 'true', DOKPLOY_APPS: JSON.stringify([{ name: 'web', id: '1', dir: 'web', health: '' }]) };
  const r = spawnSync('bash', [runtime('lint-build.sh')], { cwd, env, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /repo root: install/);
  assert.doesNotMatch(r.stdout, /lint-web|build-web|web: lint/);
  assert.match(r.stdout, /web: not checked/);
});

test('seed and smoke anywhere in a name run after the deploy', async () => {
  const cwd = repo();
  for (const name of ['db-seed', 'api-smoke']) {
    await cli(cwd, ['add', name]);
    assert.match(stepText(cwd, name), /^phase: post-deploy$/m, name);
  }
});

test('move explains an empty answer and a --after written with a space', async () => {
  const cwd = repo({ '.dokstage/steps/unit.yml': yml('test') });
  const empty = await cli(cwd, ['move', 'unit'], ['']);
  assert.match(empty.err, /say where it should run/);
  const spaced = await cli(cwd, ['move', 'unit', '--after', 'checks']);
  assert.match(spaced.err, /--after=checks/);
});

test('upgrade lists the test steps that now run even when a check fails', async () => {
  const cwd = repo({
    '.dokstage/VERSION': '0.2.0\n',
    '.dokstage/steps/db-push.yml': yml('test'),
    '.dokstage/steps/unit.yml': yml('test', 'after: lint-build\n'),
    '.dokstage/steps/release.yml': yml('pre-deploy'),
  });
  const r = await cli(cwd, ['upgrade']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /run even when another check fails: db-push\.yml\n/);
  assert.match(r.out, /--after=checks/);
});

test('seed spellings and underscores are treated like seed', async () => {
  for (const name of ['seeds', 'db-seeds', 'seeding', 'db_seed', 'Migrate']) {
    assert.throws(() => load({ [`${name}.yml`]: yml('test') }), /changes data/, name);
  }
  const cwd = repo();
  for (const name of ['seeds', 'db-seeds', 'seeding']) {
    await cli(cwd, ['add', name]);
    assert.match(stepText(cwd, name), /^phase: post-deploy$/m, name);
  }
});

test('a cancel stops the step loop, and a failed step says so in the job log', async () => {
  const cwd = stepsRepo({ 'a.yml': yml('test', '', 'touch started\n  exec sleep 5'), 'b.yml': yml('test', '', 'touch second') });
  const env = { ...process.env, RUNNER_TEMP: makeRepo() };
  const child = spawn(process.execPath, [runtime('run-steps.mjs'), '--after=lint-build'], { cwd, env, stdio: 'ignore' });
  const exited = new Promise((done) => child.on('exit', done));
  while (!existsSync(join(cwd, 'started'))) await new Promise((r) => setTimeout(r, 20));
  child.kill('SIGINT');
  assert.equal(await exited, 130);
  assert.equal(existsSync(join(cwd, 'second')), false);

  const failing = stepsRepo({ 'x.yml': yml('test', '', 'exit 3') });
  const r = spawnSync(process.execPath, [runtime('run-steps.mjs'), '--after=lint-build'], { cwd: failing, env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout + r.stderr, /::error::✖ x\.yml failed \(exit 3\)/);
});

test('a job cancelled between stages is not called a failure around the stages', async () => {
  const body = await email({ status: 'cancelled', records: [record('Config check', 'passed')] });
  assert.match(body.text, /cancelled or timed out between stages/);
  assert.doesNotMatch(body.text, /something around them did/);
});

test('a crashed Semgrep report (continue-on-error) shows as failed in a successful run, which is not called failed', async () => {
  const body = await email({ status: 'success', records: [record('Semgrep report (WARNING/INFO, not blocking)', 'failed', 'semgrep crashed'), record('Dokploy deploy', 'passed')] });
  assert.match(body.subject, /PASSED/);
  assert.match(body.text, /Staging deployed successfully/);
  assert.ok(body.text.includes('✕ Semgrep report (WARNING/INFO, not blocking)'), body.text);
  assert.doesNotMatch(body.text, /Failed stage|stages failed|semgrep crashed/);
});

test('the email does not claim nothing ran when stages had passed', async () => {
  const body = await email({ records: [record('Config check', 'passed')] });
  assert.match(body.text, /outside the Dokstage stages/);
  assert.doesNotMatch(body.text, /before the first|before any stage ran/);
});

// Copied from real runs of the pinned Semgrep, zizmor and Trivy on a fake secret.
const quoted = [
  '    src/app.py',
  '   ❯❯❱ hardcoded',
  '          hardcoded value',
  '            1┆ token = "ghp_FAKEKEY0000',
  '               FAKEKEYWRAPPED" ',
  '            ⋮┆----------------------------------------',
  '            2┆ query = FAKEKEYSECOND',
  '   ❯❯❱ next-rule',
  '          next message stays',
  '6 |       - run: echo FAKEKEYZIZMOR',
  '   3 [ ENV API_KEY=FAKEKEYTRIVY',
  '| osv-table-row | 7.5 |',
].join('\n');
const emailed = (body) => `${body.text}\n${body.html}\n${Buffer.from(body.attachments[0].content, 'base64')}`;

test('source lines quoted by scanners are not emailed, the findings are', async () => {
  const all = emailed(await email({ records: [record('SAST (Semgrep)', 'failed', quoted)] }));
  assert.doesNotMatch(all, /FAKEKEY/);
  for (const s of ['src/app.py', 'hardcoded value', 'next message stays', 'osv-table-row', 'source lines not emailed']) assert.ok(all.includes(s), s);
});

test('after a failed secrets scan only the secret scanners output is emailed', async () => {
  const body = await email({ records: [record('Secrets scan (Gitleaks)', 'failed', 'Finding: REDACTED'), record('Lint, typecheck and build', 'failed', 'Traceback: token = FAKEKEYTRACE')] });
  const all = emailed(body);
  assert.doesNotMatch(all, /FAKEKEYTRACE/);
  for (const s of ['Finding: REDACTED', 'not emailed because a secrets scan failed', '✕ Lint, typecheck and build']) assert.ok(all.includes(s), s);
});

test('a step file named like a position is not offered as a place to run after', async () => {
  const cwd = repo({ '.dokstage/steps/deploy.yml': yml('test', 'after: lint-build\n') });
  const r = await cli(cwd, ['add', 'x'], ['']);
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, /after your step "deploy"/);
});

test('the output of a stage stopped by a cancel is emailed, so a timeout shows what was hanging', async () => {
  const body = await email({ status: 'cancelled', records: [record('Dokploy deploy', 'cancelled', 'waiting for deployment xyz')], running: 'Dokploy deploy' });
  assert.match(body.text, /waiting for deployment xyz/);
  assert.ok(Buffer.from(body.attachments[0].content, 'base64').toString().includes('waiting for deployment xyz'));
});

test('a cancel between stages does not call a finished failure "stopped during"', async () => {
  const body = await email({ status: 'cancelled', records: [record('SAST (Semgrep)', 'failed', 'x')] });
  assert.match(body.text, /Failed stage: SAST \(Semgrep\)/);
  assert.doesNotMatch(body.text, /Stopped during/);
});

test('only the interrupted step is marked cancelled, even when its name matches a stage', async () => {
  const tempDir = makeRepo();
  await runStage('Health check', 'bash', ['-c', `cp ${tempDir}/running-stage.txt ${tempDir}/seen`], { tempDir, id: 'step:a.yml', ...quiet });
  assert.equal(readFileSync(join(tempDir, 'seen'), 'utf8'), 'Health check\nstep:a.yml');
  const temp = makeRepo({ 'dokstage/running-stage.txt': 'Health check\nstep:a.yml', 'dokstage/stages.jsonl': '' });
  const cwd = stepsRepo({ 'a.yml': yml('test', 'name: Health check\n') });
  let body;
  const fetchImpl = async (_u, o) => {
    body = JSON.parse(o.body);
    return { ok: true, text: async () => '' };
  };
  await runNotify({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'a@example.test', MAIL_TO: 'b@example.test', RUNNER_TEMP: temp, JOB_STATUS: 'cancelled', GITHUB_WORKSPACE: cwd }, { fetchImpl, log: () => {} });
  assert.equal(body.text.split('! Health check (cancelled)').length - 1, 1, body.text);
  assert.ok(body.text.includes('– Health check (not run)'), body.text);
});

test('the --after hint repeats the position, not the step name', async () => {
  const r = await cli(repo(), ['add', '--after', 'checks', 'e2e']);
  assert.match(r.err, /--after=checks/);
});

test('the notify script lists the steps from the copy it runs from, not the workspace a dependency install may have changed', () => {
  const temp = makeRepo({ 'dokstage/stages.jsonl': `${JSON.stringify(record('Config check', 'passed'))}\n` });
  const copy = join(temp, 'dokstage-runtime');
  cpSync(fileURLToPath(new URL('../templates/runtime', import.meta.url)), copy, { recursive: true });
  mkdirSync(join(copy, 'steps'));
  writeFileSync(join(copy, 'steps/migrate.yml'), yml('pre-deploy', 'name: Real migrate\n'));
  const cwd = stepsRepo({ 'migrate.yml': yml('pre-deploy', 'name: Planted step\n') });
  // the child sends through Resend; fetch is replaced so the email lands in a file
  const out = join(temp, 'email.json');
  const capture = join(temp, 'capture.mjs');
  writeFileSync(capture, `import { writeFileSync } from 'node:fs';\nglobalThis.fetch = async (_u, o) => (writeFileSync(${JSON.stringify(out)}, o.body), { ok: true, text: async () => '' });\n`);
  const env = { ...process.env, MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'a@example.test', MAIL_TO: 'b@example.test', RUNNER_TEMP: temp, JOB_STATUS: 'failure', GITHUB_WORKSPACE: cwd };
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(capture).href, join(copy, 'notify.mjs')], { cwd, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const { text } = JSON.parse(readFileSync(out, 'utf8'));
  assert.ok(text.includes('Real migrate (not run)'), text);
  assert.equal(text.includes('Planted step'), false, text);
});
