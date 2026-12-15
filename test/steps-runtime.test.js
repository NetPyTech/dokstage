import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers.js';
import { parseStepYaml, StepFileError } from '../templates/runtime/mini-yaml.mjs';
import { loadSteps, runPhase } from '../templates/runtime/steps.mjs';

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

test('loadSteps orders by phase then filename', () => {
  const dir = dirWith({
    'b-seed.yml': 'phase: post-deploy\nrun: |\n  echo s\n',
    'z-test.yml': 'phase: test\nrun: |\n  echo z\n',
    'a-test.yml': 'phase: test\nrun: |\n  echo a\n',
    'm.yml': 'phase: pre-deploy\nrun: |\n  echo m\n',
  });
  assert.deepEqual(loadSteps(dir).map((s) => s.file), ['a-test.yml', 'z-test.yml', 'm.yml', 'b-seed.yml']);
});

test('loadSteps applies defaults: required true, no secrets, name from filename', () => {
  const [s] = loadSteps(dirWith({ 'unit.yml': 'phase: test\nrun: |\n  npm test\n' }));
  assert.deepEqual({ name: s.name, required: s.required, secrets: s.secrets }, { name: 'unit', required: true, secrets: [] });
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

const step = (o) => ({ file: 'x.yml', name: 'x', phase: 'test', required: true, secrets: [], run: 'true', ...o });
const fakeSpawn = () => {
  const calls = [];
  const fn = (cmd, args, opts) => {
    calls.push({ cmd, args, env: opts.env });
    return { status: fn.statuses?.shift() ?? 0 };
  };
  fn.calls = calls;
  return fn;
};

test('runPhase exports only declared secrets and never DOKSTAGE_SECRETS', () => {
  const spawn = fakeSpawn();
  const r = runPhase({
    steps: [step({ secrets: ['A'] })], phase: 'test', spawn,
    secrets: { A: 'a-val', B: 'b-val' }, env: { PATH: '/bin', DOKSTAGE_SECRETS: '{"B":"b"}' },
  });
  assert.equal(r.ok, true);
  assert.equal(spawn.calls[0].env.A, 'a-val');
  assert.equal(spawn.calls[0].env.B, undefined);
  assert.equal(spawn.calls[0].env.DOKSTAGE_SECRETS, undefined);
  assert.deepEqual(spawn.calls[0].args.slice(0, 2), ['-eo', 'pipefail']);
});

test('runPhase fails a step whose declared secret is missing and names it', () => {
  const logs = [];
  const r = runPhase({ steps: [step({ secrets: ['NEEDED'] })], phase: 'test', spawn: fakeSpawn(), secrets: {}, log: (m) => logs.push(m) });
  assert.equal(r.ok, false);
  assert.match(logs.join('\n'), /NEEDED/);
});

test('runPhase: required:false failure is warned and the next step still runs', () => {
  const spawn = fakeSpawn();
  spawn.statuses = [1, 0];
  const r = runPhase({ steps: [step({ file: 'a.yml', required: false }), step({ file: 'b.yml' })], phase: 'test', spawn });
  assert.equal(r.ok, true);
  assert.deepEqual(r.results.map((x) => x.status), ['warned', 'passed']);
});

test('runPhase: a required failure stops later steps', () => {
  const spawn = fakeSpawn();
  spawn.statuses = [1];
  const r = runPhase({ steps: [step({ file: 'a.yml' }), step({ file: 'b.yml' })], phase: 'test', spawn });
  assert.equal(r.ok, false);
  assert.equal(spawn.calls.length, 1);
});

test('runPhase only runs steps of the requested phase', () => {
  const spawn = fakeSpawn();
  runPhase({ steps: [step({ phase: 'post-deploy' })], phase: 'test', spawn });
  assert.equal(spawn.calls.length, 0);
});

test('runPhase with the real bash fails on a non-zero exit', () => {
  const r = runPhase({ steps: [step({ run: 'exit 3' })], phase: 'test', env: { PATH: process.env.PATH } });
  assert.equal(r.ok, false);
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

test('runPhase reports why a step could not start (e.g. bash missing)', () => {
  const logs = [];
  const spawn = () => ({ status: null, error: new Error('spawn bash ENOENT') });
  const r = runPhase({ steps: [step({})], phase: 'test', spawn, log: (m) => logs.push(m) });
  assert.equal(r.ok, false);
  assert.match(logs.join('\n'), /ENOENT/);
});

test('run-steps accepts a --dir whose path contains "="', async () => {
  const { main } = await import('../templates/runtime/run-steps.mjs');
  // the step fails, so a wrongly truncated --dir (no steps found => success) would make this test fail
  const dir = `${makeRepo({ 'a=b/steps/x.yml': 'phase: test\nrun: |\n  exit 1\n' })}/a=b/steps`;
  assert.equal(main(['--phase=test', `--dir=${dir}`], { PATH: process.env.PATH }), 1);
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

test('a declared secret named like an object property (toString, constructor, __proto__) counts as MISSING unless it really exists', () => {
  for (const name of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    const logs = [];
    const spawn = fakeSpawn();
    const r = runPhase({ steps: [step({ secrets: [name] })], phase: 'test', spawn, secrets: {}, log: (m) => logs.push(m) });
    assert.equal(r.ok, false, name);
    assert.equal(spawn.calls.length, 0, `${name}: the step must not run`);
    assert.match(logs.join(), new RegExp(name));
  }
});
