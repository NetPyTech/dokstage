import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers.js';
import { parseStepYaml, StepFileError } from '../templates/runtime/mini-yaml.mjs';
import { loadSteps, runSlot } from '../templates/runtime/steps.mjs';

const migrate = `name: Database migrations
phase: pre-deploy
required: true
secrets: [STAGING_DATABASE_URL, OTHER]
run: |
  # detected: alembic.ini
  alembic upgrade head
`;

test('parseStepYaml parses the migrate.yml shape from the spec', () => {
  assert.deepEqual({ ...parseStepYaml(migrate, 'migrate.yml') }, {
    name: 'Database migrations',
    phase: 'pre-deploy',
    required: true,
    secrets: ['STAGING_DATABASE_URL', 'OTHER'],
    run: '# detected: alembic.ini\nalembic upgrade head\n',
  });
});

test('parseStepYaml throws StepFileError for tab-indented or nested content', () => {
  assert.throws(() => parseStepYaml('name: x\n\tphase: test\n', 'a.yml'), (e) => e instanceof StepFileError && /a\.yml:2/.test(e.message));
  assert.throws(() => parseStepYaml('name: x\nnested:\n  k: v\n', 'a.yml'), StepFileError);
});

const dirWith = (files) => `${makeRepo(Object.fromEntries(Object.entries(files).map(([k, v]) => [`steps/${k}`, v])))}/steps`;

test('loadSteps orders by where a step runs, then filename', () => {
  const dir = dirWith({
    'b-seed.yml': 'phase: post-deploy\nrun: |\n  echo s\n',
    'z-test.yml': 'phase: test\nrun: |\n  echo z\n',
    'a-test.yml': 'phase: test\nrun: |\n  echo a\n',
    'm.yml': 'phase: pre-deploy\nrun: |\n  echo m\n',
  });
  assert.deepEqual(loadSteps(dir).map((s) => s.file), ['a-test.yml', 'z-test.yml', 'm.yml', 'b-seed.yml']);
});

test('loadSteps applies defaults: no secrets, name from filename, the usual place for its phase', () => {
  const [s] = loadSteps(dirWith({ 'unit.yml': 'phase: test\nrun: |\n  npm test\n' }));
  assert.deepEqual({ name: s.name, after: s.after, secrets: s.secrets }, { name: 'unit', after: 'lint-build', secrets: [] });
});

test("loadSteps throws StepFileError naming file and line for unknown phase 'deploy'", () => {
  const dir = dirWith({ 'bad.yml': 'name: x\nphase: deploy\nrun: |\n  echo hi\n' });
  assert.throws(() => loadSteps(dir), (e) => e instanceof StepFileError && /bad\.yml:2/.test(e.message) && /deploy/.test(e.message));
});

test('loadSteps rejects a comments-only run as "run is empty"', () => {
  const dir = dirWith({ 'e.yml': 'phase: test\nrun: |\n  # npm test\n' });
  assert.throws(() => loadSteps(dir), (e) => e instanceof StepFileError && /run is empty/.test(e.message));
});

test('loadSteps returns [] for a missing directory', () => {
  assert.deepEqual(loadSteps('/nonexistent/dokstage-steps'), []);
});

const step = (o) => ({ id: 'x', file: 'x.yml', name: 'x', phase: 'test', slot: 'lint-build', secrets: [], run: 'true', ...o });
const fakeRun = () => {
  const calls = [];
  const fn = async (s, env, missing) => {
    calls.push({ env, missing });
    return fn.statuses?.shift() ?? 0;
  };
  fn.calls = calls;
  return fn;
};

test('a step gets only its declared secrets, never DOKSTAGE_SECRETS', async () => {
  const run = fakeRun();
  const r = await runSlot({ steps: [step({ secrets: ['A'] })], slot: 'lint-build', run, secrets: { A: 'a-val', B: 'b-val' }, env: { PATH: '/bin', DOKSTAGE_SECRETS: '{"B":"b"}' } });
  assert.equal(r.ok, true);
  assert.equal(run.calls[0].env.A, 'a-val');
  assert.equal(run.calls[0].env.B, undefined);
  assert.equal(run.calls[0].env.DOKSTAGE_SECRETS, undefined);
});

test('a declared secret that is missing is named to the runner of the step', async () => {
  const run = fakeRun();
  await runSlot({ steps: [step({ secrets: ['NEEDED'] })], slot: 'lint-build', run, secrets: {} });
  assert.deepEqual(run.calls[0].missing, ['NEEDED']);
});

test('runSlot only runs steps of the requested place', async () => {
  const run = fakeRun();
  await runSlot({ steps: [step({ slot: 'checks' })], slot: 'lint-build', run });
  assert.equal(run.calls.length, 0);
});

test('a step with a non-zero exit fails the real run-steps command', async () => {
  const { main } = await import('../templates/runtime/run-steps.mjs');
  const dir = dirWith({ 'x.yml': 'phase: test\nrun: |\n  exit 3\n' });
  assert.equal(await main(['--after=lint-build', `--dir=${dir}`], { PATH: process.env.PATH, RUNNER_TEMP: makeRepo() }), 1);
});

test('step files with Windows (CRLF) line endings parse the same as LF', () => {
  const lf = 'name: Unit\nphase: test\nsecrets: [A, B]\nrun: |\n  echo hi\n  echo there\n';
  assert.deepEqual({ ...parseStepYaml(lf.replace(/\n/g, '\r\n'), 'a.yml') }, { ...parseStepYaml(lf, 'a.yml') });
});

test('a # inside quotes is kept, a trailing comment outside quotes is dropped', () => {
  assert.equal(parseStepYaml('name: "Build # 1"\n', 'a.yml').name, 'Build # 1');
  assert.equal(parseStepYaml("name: 'Build # 1'  # note\n", 'a.yml').name, 'Build # 1');
  assert.equal(parseStepYaml('name: Unit   # note\n', 'a.yml').name, 'Unit');
});

test('unsupported block scalar styles (|-, |+, >) are rejected, not run as a literal command', () => {
  for (const style of ['|-', '|+', '>', '>-']) {
    assert.throws(() => parseStepYaml(`run: ${style}\n  echo hi\n`, 'a.yml'), (e) => e instanceof StepFileError && /only/.test(e.message), style);
  }
});

test('run-steps accepts a --dir whose path contains "="', async () => {
  const { main } = await import('../templates/runtime/run-steps.mjs');
  // the step fails, so a wrongly truncated --dir (no steps found => success) would make this test fail
  const dir = `${makeRepo({ 'a=b/steps/x.yml': 'phase: test\nrun: |\n  exit 1\n' })}/a=b/steps`;
  assert.equal(await main(['--after=lint-build', `--dir=${dir}`], { PATH: process.env.PATH, RUNNER_TEMP: makeRepo() }), 1);
});

test('an unknown key in a step file (e.g. the typo "secerts") is an error naming file:line, not silently ignored', () => {
  const dir = dirWith({ 'a.yml': 'phase: test\nsecerts: [DB_URL]\nrun: |\n  echo hi\n' });
  assert.throws(() => loadSteps(dir), (e) => e instanceof StepFileError && /a\.yml:2/.test(e.message) && /secerts/.test(e.message) && /secrets/.test(e.message));
});

test('step files are found case-insensitively (.YML) and an unreadable "*.yml" entry is a step-file error, not a stack trace', () => {
  assert.equal(loadSteps(dirWith({ 'A.YML': 'phase: test\nrun: |\n  echo hi\n' })).length, 1);
  assert.throws(() => loadSteps(dirWith({ 'dir.yml/inner.txt': 'x' })), (e) => e instanceof StepFileError && /dir\.yml/.test(e.message));
});

test('the documented example (trailing comments after true, lists and |) parses', () => {
  const doc = 'name: Database migrations          # optional\nphase: pre-deploy                  # test | pre-deploy | post-deploy\nrequired: true                     # optional, default true\nsecrets: [STAGING_DATABASE_URL]    # optional\nrun: |   # shell\n  alembic upgrade head\n';
  assert.deepEqual({ ...parseStepYaml(doc, 'a.yml') }, { name: 'Database migrations', phase: 'pre-deploy', required: true, secrets: ['STAGING_DATABASE_URL'], run: 'alembic upgrade head\n' });
});

test('tabs in the indentation of a run: block are an error with file:line, not a silent re-indent', () => {
  assert.throws(() => parseStepYaml('run: |\n\techo hi\n', 'a.yml'), (e) => e instanceof StepFileError && /a\.yml:2/.test(e.message) && /tab/i.test(e.message));
});

test('a declared secret named like an object property (toString, constructor, __proto__) counts as MISSING unless it really exists', async () => {
  for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    const run = fakeRun();
    await runSlot({ steps: [step({ secrets: [name] })], slot: 'lint-build', run, secrets: {} });
    assert.deepEqual(run.calls[0].missing, [name]);
    assert.equal(Object.hasOwn(run.calls[0].env, name), false, name);
  }
});
