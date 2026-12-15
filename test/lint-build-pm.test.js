import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { makeRepo } from './helpers.js';

const script = fileURLToPath(new URL('../templates/runtime/lint-build.sh', import.meta.url));

function run(files) {
  const dir = makeRepo(files);
  const bin = join(dir, '.stubs');
  mkdirSync(bin);
  for (const name of ['npm', 'npx', 'pnpm', 'yarn', 'corepack']) {
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${dir}/calls.log"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const r = spawnSync('bash', [script], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, OXLINT_VERSION: '1', RUFF_VERSION: '1', RUNNER_TEMP: dir } });
  let calls = '';
  try { calls = readFileSync(join(dir, 'calls.log'), 'utf8'); } catch { /* none */ }
  return { r, calls };
}

const PKG = '{"scripts":{"lint":"x","build":"y"}}';

test('a pnpm project is installed with pnpm (frozen lockfile), not npm install', () => {
  const { r, calls } = run({ 'package.json': PKG, 'pnpm-lock.yaml': 'lockfileVersion: 9\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(calls, /corepack pnpm install --frozen-lockfile/);
  assert.doesNotMatch(calls, /(^|\s)npm (ci|install)/m);
});

test('a yarn project is installed with yarn (frozen lockfile)', () => {
  const { calls } = run({ 'package.json': PKG, 'yarn.lock': '# yarn\n' });
  assert.match(calls, /corepack yarn install/);
  assert.doesNotMatch(calls, /(^|\s)npm (ci|install)/m);
});

test('npm projects keep using npm ci / npm install', () => {
  assert.match(run({ 'package.json': PKG, 'package-lock.json': '{}' }).calls, /npm ci/);
  assert.match(run({ 'package.json': PKG }).calls, /npm install/);
});
