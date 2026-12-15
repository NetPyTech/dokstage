#!/usr/bin/env node
// Runs before `npm publish`: fails if the tarball would contain repo-only paths.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const UNWANTED = /^(docs|test|tests|\.github|\.superpowers|scripts)\//;
export const findUnwanted = (paths) => paths.filter((p) => UNWANTED.test(p));

const PACK_ARGS = ['pack', '--dry-run', '--json'];

// Inside `npm publish`, npm_execpath points at npm's own script: run it with node, no shell. By hand on Windows
// `npm` is a .cmd shim that only resolves through a shell.
export function npmInvocation(env, platform) {
  if (env.npm_execpath) return { cmd: process.execPath, args: [env.npm_execpath, ...PACK_ARGS], shell: false };
  return { cmd: 'npm', args: PACK_ARGS, shell: platform === 'win32' };
}

// compared as real paths: on Windows or macOS the drive letter or folder may differ in case from import.meta.url
const sameFile = (a, b) => { try { return realpathSync(a) === realpathSync(b); } catch { return false; } };
if (process.argv[1] && sameFile(fileURLToPath(import.meta.url), process.argv[1])) {
  const { cmd, args, shell } = npmInvocation(process.env, process.platform);
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell });
  if (r.status !== 0) {
    console.error(r.stderr);
    process.exit(1);
  }
  const out = JSON.parse(r.stdout);
  const paths = (Array.isArray(out) ? out[0] : Object.values(out)[0]).files.map((f) => f.path);
  const bad = findUnwanted(paths);
  if (bad.length) {
    console.error(`Refusing to publish: the package would contain repo-only files:\n  ${bad.join('\n  ')}\nnpm matches "files" case-insensitively, so a lowercase docs/ folder is packed together with Docs/. Publish from CI (a clean checkout), or remove those files first.`);
    process.exit(1);
  }
  console.log(`pack check ok (${paths.length} files)`);
}
