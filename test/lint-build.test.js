import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { makeRepo } from './helpers.js';

const script = fileURLToPath(new URL('../templates/runtime/lint-build.sh', import.meta.url));

// npm/npx stubs that record how they were called, so no network or real install happens
function run(files, { withTsc = false, env = {} } = {}) {
  const dir = makeRepo(files);
  const bin = join(dir, '.stubs');
  mkdirSync(bin);
  for (const name of ['npm', 'npx']) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${dir}/calls.log"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  if (withTsc) {
    mkdirSync(join(dir, 'node_modules/.bin'), { recursive: true });
    writeFileSync(join(dir, 'node_modules/.bin/tsc'), `#!/bin/sh\necho "local-tsc $*" >> "${dir}/calls.log"\n`);
    chmodSync(join(dir, 'node_modules/.bin/tsc'), 0o755);
  }
  const r = spawnSync('bash', [script], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, OXLINT_VERSION: '1.0.0', RUFF_VERSION: '1.0.0', RUNNER_TEMP: dir, ...env } });
  let calls = '';
  try { calls = readFileSync(join(dir, 'calls.log'), 'utf8'); } catch { /* nothing was called */ }
  return { r, calls, out: r.stdout + r.stderr };
}

const NODE = { 'package.json': '{"scripts":{"lint":"x","build":"y"}}', 'tsconfig.json': '{}' };

test('tsconfig.json without a local typescript never runs `npx tsc` (that installs an unrelated npm package named tsc)', () => {
  const { r, calls, out } = run(NODE);
  assert.equal(r.status, 0, out);
  assert.doesNotMatch(calls, /npx[^\n]*tsc/);
  assert.match(out, /typescript is not installed/i);
  assert.match(calls, /npm run lint/);
  assert.match(calls, /npm run build/);
});

test('with a local typescript, the project\'s own tsc runs', () => {
  const { r, calls, out } = run(NODE, { withTsc: true });
  assert.equal(r.status, 0, out);
  assert.match(calls, /local-tsc --noEmit/);
  assert.doesNotMatch(calls, /npx/);
});

test('a DOKPLOY_APPS folder that does not exist is a reported failure, and the other apps are still checked', () => {
  const apps = [{ name: 'gone', id: '1', dir: 'gone' }, { name: 'web', id: '2', dir: 'web' }];
  const { r, calls, out } = run({ 'web/package.json': '{"scripts":{"lint":"x"}}' }, { env: { DOKPLOY_APPS: JSON.stringify(apps) } });
  assert.equal(r.status, 1, out);
  assert.match(out, /::error::gone: folder not found/);
  assert.match(out, /Lint, typecheck and build failed:\n {2}- gone: folder not found/);
  assert.match(calls, /npm run lint/);
});

test('with no lint script anywhere, oxlint runs once at the root (it covers the app folders too)', () => {
  const apps = [{ name: 'web', id: '1', dir: 'web' }];
  const { r, calls, out } = run({ 'package.json': '{}', 'web/package.json': '{}' }, { env: { DOKPLOY_APPS: JSON.stringify(apps) } });
  assert.equal(r.status, 0, out);
  assert.equal(calls.match(/npx --yes oxlint/g)?.length, 1, calls);
});
