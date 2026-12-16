import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { makeRepo } from './helpers.js';
import { phaseFor, validateStepName } from '../src/lib/steps.js';
import add from '../src/commands/add.js';
import steps from '../src/commands/steps.js';
import move from '../src/commands/move.js';
import { parseStepYaml } from '../templates/runtime/mini-yaml.mjs';
import { loadSteps } from '../templates/runtime/steps.mjs';

const ctx = (cwd, positional) => {
  const o = { out: '', err: '' };
  return { o, c: { positional, flags: {}, cwd, env: {}, io: { out: (s) => (o.out += s), err: (s) => (o.err += s) }, deps: {} } };
};
const stepsDir = (cwd) => join(cwd, '.dokstage/steps');

test('phaseFor maps names to phases', () => {
  const t = { test: 'test', e2e: 'test', migrate: 'pre-deploy', seed: 'post-deploy', smoke: 'post-deploy', whatever: 'test' };
  for (const [name, phase] of Object.entries(t)) assert.equal(phaseFor(name), phase, name);
});

test('validateStepName rejects path-like, uppercase and empty names', () => {
  for (const bad of ['../x', 'Test', '', 'a/b', '-x', 'a b']) assert.throws(() => validateStepName(bad), undefined, JSON.stringify(bad));
  assert.doesNotThrow(() => validateStepName('db-migrate2'));
});

test('add with an invalid name exits 1 and writes nothing', async () => {
  const cwd = makeRepo();
  for (const bad of ['../x', 'Test', undefined]) {
    const { c } = ctx(cwd, bad === undefined ? [] : [bad]);
    assert.equal(await add(c), 1);
  }
  assert.equal(existsSync(stepsDir(cwd)), false);
  assert.equal(existsSync(join(cwd, '..', 'x.yml')), false);
});

test('add refuses to overwrite an existing step', async () => {
  const cwd = makeRepo();
  assert.equal(await add(ctx(cwd, ['test']).c), 0);
  const file = join(stepsDir(cwd), 'test.yml');
  writeFileSync(file, 'phase: test\nrun: |\n  mine\n');
  assert.equal(await add(ctx(cwd, ['test']).c), 1);
  assert.equal(readFileSync(file, 'utf8'), 'phase: test\nrun: |\n  mine\n');
});

test('add refuses when the step exists under an upper-case extension (test.YML is already the step "test")', async () => {
  const cwd = makeRepo({ '.dokstage/steps/test.YML': 'phase: test\nrun: |\n  mine\n' });
  const { c, o } = ctx(cwd, ['test']);
  assert.equal(await add(c), 1);
  assert.match(o.err, /test\.YML already exists/);
  assert.equal(existsSync(join(stepsDir(cwd), 'test.yml')), false);
});

test('add fails, not "created", when the write is skipped because the file exists (Test.yml on a case-insensitive disk)', async () => {
  const cwd = makeRepo({ '.dokstage/steps/test.yml': 'mine\n' });
  // stand-in for macOS/Windows: the listing does not show the step, yet the file is there
  const real = fs.readdirSync;
  fs.readdirSync = (p, ...a) => (String(p) === stepsDir(cwd) ? [] : real(p, ...a));
  syncBuiltinESMExports();
  try {
    const { c, o } = ctx(cwd, ['test']);
    assert.equal(await add(c), 1);
    assert.match(o.err, /already exists; edit it instead/);
    assert.doesNotMatch(o.out, /created/);
  } finally {
    fs.readdirSync = real;
    syncBuiltinESMExports();
  }
  assert.equal(readFileSync(join(stepsDir(cwd), 'test.yml'), 'utf8'), 'mine\n');
});

test('add and move refuse an empty --after= instead of using the default position', async () => {
  const cwd = makeRepo({ '.dokstage/steps/unit.yml': 'phase: test\nafter: lint-build\nrun: |\n  x\n' });
  const { c, o } = ctx(cwd, ['migrate']);
  c.flags = { after: '' };
  assert.equal(await add(c), 1);
  assert.match(o.err, /--after needs a value/);
  assert.equal(existsSync(join(stepsDir(cwd), 'migrate.yml')), false);
  const m = ctx(cwd, ['unit']);
  m.c.flags = { after: '' };
  assert.equal(await move(m.c), 1);
  assert.match(m.o.err, /--after needs a value/);
});

test('add migrate in a repo with alembic.ini suggests alembic upgrade head', async () => {
  const cwd = makeRepo({ 'alembic.ini': '' });
  await add(ctx(cwd, ['migrate']).c);
  const text = readFileSync(join(stepsDir(cwd), 'migrate.yml'), 'utf8');
  assert.match(text, /# alembic upgrade head/);
  assert.match(text, /phase: pre-deploy/);
});

test('add test in a repo with scripts.test suggests npm test', async () => {
  const cwd = makeRepo({ 'package.json': '{"scripts":{"test":"x"}}' });
  await add(ctx(cwd, ['test']).c);
  assert.match(readFileSync(join(stepsDir(cwd), 'test.yml'), 'utf8'), /# npm test/);
});

test('every generated template parses, but loadSteps rejects it until edited', async () => {
  const cwd = makeRepo();
  for (const n of ['test', 'e2e', 'migrate', 'seed', 'smoke', 'custom-thing']) {
    await add(ctx(cwd, [n]).c);
    const text = readFileSync(join(stepsDir(cwd), `${n}.yml`), 'utf8');
    assert.doesNotThrow(() => parseStepYaml(text, `${n}.yml`));
  }
  assert.throws(() => loadSteps(stepsDir(cwd)), /run is empty/);
});

test('steps prints the pipeline with your steps in order, and (none) when there are none', async () => {
  const empty = ctx(makeRepo(), []);
  assert.equal(await steps(empty.c), 0);
  assert.match(empty.o.out, /\(none\)/);

  const cwd = makeRepo({
    '.dokstage/steps/m.yml': 'name: Migrate\nphase: pre-deploy\nrun: |\n  echo m\n',
    '.dokstage/steps/t.yml': 'name: Unit\nphase: test\nrun: |\n  echo t\n',
  });
  const r = ctx(cwd, []);
  assert.equal(await steps(r.c), 0);
  const mine = r.o.out.split('\n').filter((l) => l.startsWith('+ '));
  assert.deepEqual(mine, ['+ Unit  (t.yml, check)', '+ Migrate  (m.yml, only if all checks pass)']);
});

test('steps surfaces a step file error with exit 1', async () => {
  const r = ctx(makeRepo({ '.dokstage/steps/bad.yml': 'phase: nope\nrun: |\n  x\n' }), []);
  assert.equal(await steps(r.c), 1);
  assert.match(r.o.err, /bad\.yml:1/);
});

test('steps shows a freshly added step in the plan, then says why the pipeline would reject it', async () => {
  const cwd = makeRepo();
  const a = ctx(cwd, ['migrate']);
  assert.equal(await add(a.c), 0);
  assert.match(a.o.out, /refuses this step until its "run:" section has real commands/);
  const r = ctx(cwd, []);
  assert.equal(await steps(r.c), 1);
  assert.match(r.o.out, /\+ .*\(migrate\.yml, only if all checks pass\)/);
  assert.match(r.o.err, /run is empty/);
});

test('renderStep inserts detected file names literally, even ones with $-patterns', async () => {
  const { renderStep } = await import('../src/lib/steps.js');
  const text = renderStep('migrate', { dir: makeRepo({ 'knexfile.$&x.js': '' }) });
  assert.ok(text.includes('# detected: knexfile.$&x.js'), text);
});
