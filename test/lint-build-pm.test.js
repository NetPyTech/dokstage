import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { makeRepo } from './helpers.js';

const script = fileURLToPath(new URL('../templates/runtime/lint-build.sh', import.meta.url));

// stubs: replace a fake's script body (null: no such command); path: what follows the fakes on PATH
function run(files, { stubs = {}, path = process.env.PATH, env = {} } = {}) {
  const dir = makeRepo(files);
  const bin = join(dir, '.stubs');
  mkdirSync(bin);
  const fakes = Object.fromEntries(['npm', 'npx', 'pnpm', 'yarn', 'corepack'].map((name) => [name, `echo "${name} $*" >> "${dir}/calls.log"`]));
  // like the real one, `corepack enable --install-directory <dir> pnpm yarn` puts pnpm and yarn shims in <dir>
  fakes.corepack += `\nif [ "$1" = enable ]; then for pm in pnpm yarn; do printf '#!/bin/sh\\necho "shim-%s $*" >> "${dir}/calls.log"\\n' $pm > "$3/$pm"; chmod +x "$3/$pm"; done; fi`;
  for (const [name, body] of Object.entries({ ...fakes, ...stubs })) {
    if (body === null) continue;
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const r = spawnSync('bash', [script], { cwd: dir, encoding: 'utf8', env: { PATH: `${bin}:${path}`, OXLINT_VERSION: '1', RUFF_VERSION: '1', RUNNER_TEMP: dir, ...env } });
  let calls = '';
  try { calls = readFileSync(join(dir, 'calls.log'), 'utf8'); } catch { /* none */ }
  return { r, calls, dir };
}

const PKG = '{"scripts":{"lint":"x","build":"y"}}';

test('a pnpm project is installed with pnpm (frozen lockfile), not npm install', () => {
  const { r, calls } = run({ 'package.json': PKG, 'pnpm-lock.yaml': 'lockfileVersion: 9\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(calls, /corepack pnpm install --frozen-lockfile/);
  assert.doesNotMatch(calls, /(^|\s)npm (ci|install)/m);
});

test('a yarn project is installed with yarn, with the frozen-lockfile flag its yarn version honours', () => {
  // yarn 1 accepts --immutable without error but still rewrites the lockfile
  const classic = run({ 'package.json': PKG, 'yarn.lock': '# yarn lockfile v1\n' }).calls;
  assert.match(classic, /^corepack yarn install --frozen-lockfile$/m);
  assert.doesNotMatch(classic, /--immutable|(^|\s)npm (ci|install)/m);
  const berry = run({ 'package.json': PKG, 'yarn.lock': '__metadata:\n  version: 8\n' }).calls;
  assert.match(berry, /^corepack yarn install --immutable$/m);
  assert.doesNotMatch(berry, /--frozen-lockfile/);
});

test('under Yarn Plug\'n\'Play, scripts and tsc run through yarn, as there is no node_modules/.bin', () => {
  const files = { 'yarn.lock': '__metadata:\n', '.pnp.cjs': '', 'tsconfig.json': '{}' };
  const pkg = (extra) => JSON.stringify({ scripts: { lint: 'x', build: 'y' }, ...extra });
  const { r, calls } = run({ ...files, 'package.json': pkg({ devDependencies: { typescript: '5' } }) });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(calls, /^corepack yarn run lint$/m);
  assert.match(calls, /^corepack yarn run tsc --noEmit$/m);
  assert.match(calls, /^corepack yarn run build$/m);
  assert.doesNotMatch(calls, /npm run/);
  const noTs = run({ ...files, 'package.json': pkg() });
  assert.doesNotMatch(noTs.calls, /tsc/);
  assert.match(noTs.r.stdout, /typescript is not installed/);
});

test('an npm app folder outside a Plug\'n\'Play root workspace still runs its scripts with npm', () => {
  const apps = JSON.stringify([{ name: 'tools', id: 'x', dir: 'tools' }]);
  const { r, calls } = run({ 'package.json': JSON.stringify({ workspaces: ['packages/*'] }), 'yarn.lock': '__metadata:\n', '.pnp.cjs': '', 'tools/package.json': PKG, 'tools/package-lock.json': '{}' }, { env: { DOKPLOY_APPS: apps } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(calls, /^npm run lint$/m);
  assert.match(calls, /^npm run build$/m);
});

test('the corepack shims are also added to $GITHUB_PATH, for the steps that run after lint and build', () => {
  const { r, dir } = run({ 'package.json': PKG }, { env: { GITHUB_PATH: 'gh-path' } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(dir, 'gh-path'), 'utf8'), `${join(dir, 'dokstage-corepack')}\n`);
});

test('npm projects keep using npm ci / npm install', () => {
  assert.match(run({ 'package.json': PKG, 'package-lock.json': '{}' }).calls, /npm ci/);
  assert.match(run({ 'package.json': PKG }).calls, /npm install/);
});

test('project scripts can call pnpm: the corepack shims are put on PATH before `npm run build`', async () => {
  const { symlinkSync } = await import('node:fs');
  const nodeOnly = makeRepo();
  symlinkSync(process.execPath, join(nodeOnly, 'node'));
  // npm runs the script through sh; no real pnpm anywhere on PATH
  const npm = 'if [ "$1" = run ]; then exec sh -c "$(node -p "require(\'./package.json\').scripts[\'$2\']")"; fi';
  const { r, calls } = run({ 'package.json': '{"scripts":{"build":"pnpm -r build"}}', 'pnpm-lock.yaml': 'lockfileVersion: 9\n' }, { stubs: { npm, pnpm: null, yarn: null }, path: `${nodeOnly}:/usr/bin:/bin` });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(calls, /corepack enable --install-directory \S+dokstage-corepack pnpm yarn/);
  assert.match(calls, /shim-pnpm -r build/);
});
