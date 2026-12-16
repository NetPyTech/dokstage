#!/usr/bin/env node
// Several applications in one repo: the DOKPLOY_APPS variable, a JSON list of {name, id, dir, health}.
// Also records what happened to each app, so the email can say so.
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';

export function isHttpUrl(value) {
  try {
    return /^https?:$/.test(new URL(value).protocol);
  } catch {
    return false;
  }
}

// One spelling per folder, so "./apps/web/" matches the workspace pattern "apps/*".
const tidy = (dir) => posix.normalize(dir.replaceAll('\\', '/')).replace(/(?<=[^/])\/+$/, '');

// null = the variable is unset (single-app mode). Anything wrong throws: a half-read list must not deploy.
export function parseApps(env) {
  const raw = String(env.DOKPLOY_APPS ?? '').trim();
  if (!raw) return null;
  const fail = (why) => {
    throw new Error(`DOKPLOY_APPS ${why}`);
  };
  let list;
  try {
    list = JSON.parse(raw);
  } catch {
    fail('is not valid JSON');
  }
  if (!Array.isArray(list) || !list.length) fail('must be a non-empty list');
  const seen = new Set();
  return list.map((a) => {
    const { name, id, dir = '.', health = '' } = a ?? {};
    if (typeof name !== 'string' || !name.trim() || /[\r\n]/.test(name)) fail('has an entry without a name');
    if (seen.has(name.toLowerCase())) fail(`lists "${name}" twice`);
    seen.add(name.toLowerCase());
    if (typeof id !== 'string' || !id) fail(`: "${name}" has no id`);
    if (typeof dir !== 'string' || !dir || /^([/\\]|[A-Za-z]:)|(^|[/\\])\.\.([/\\]|$)|[\r\n]/.test(dir)) fail(`: "${name}" needs a folder inside the repo`);
    if (health !== '' && !isHttpUrl(health)) fail(`: "${name}" has a health URL that is not http(s)`);
    return { name, id, dir: tidy(dir), health };
  });
}

// The package list of a pnpm-workspace.yaml (block or [inline] form); the file may also hold settings only.
function pnpmPackages(text) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/(^|\s)#.*$/, '').trimEnd()).filter(Boolean);
  const start = lines.findIndex((l) => /^packages\s*:/.test(l));
  if (start < 0) return [];
  const block = [lines[start].replace(/^packages\s*:/, '')];
  for (const line of lines.slice(start + 1)) {
    if (!/^[\s\-[\]]/.test(line)) break; // the next top-level key
    block.push(line);
  }
  const inline = block.join(' ').trim();
  if (inline.startsWith('[')) return [...inline.matchAll(/'([^']*)'|"([^"]*)"|([^\s,[\]]+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  return block.map((l) => /^\s*-\s*(['"]?)(.+?)\1$/.exec(l)?.[2]).filter(Boolean);
}

// apps/{web,api} -> apps/web, apps/api
const braces = (pattern) => {
  const m = /\{([^{}]*)\}/.exec(pattern);
  return m ? m[1].split(',').flatMap((part) => braces(pattern.slice(0, m.index) + part + pattern.slice(m.index + m[0].length))) : [pattern];
};

const glob = (pattern) => {
  const body = pattern.replace(/^\.\//, '').replace(/\/+$/, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${body.replace(/\*\*\/|\*\*|\*/g, (m) => (m === '*' ? '[^/]*' : m === '**' ? '.*' : '(?:.*/)?'))}$`);
};

// Is `dir` listed as a workspace of the root project? Only those are installed by the root install.
export function isWorkspaceMember(root, dir) {
  const read = (f) => (existsSync(join(root, f)) ? readFileSync(join(root, f), 'utf8') : '');
  let pkg;
  try {
    pkg = JSON.parse(read('package.json'));
  } catch {
    return false;
  }
  // membership follows whatever does the root install: pnpm reads only its own file, npm and yarn only package.json
  const listed = pkg.workspaces?.packages ?? pkg.workspaces;
  const patterns = existsSync(join(root, 'pnpm-lock.yaml')) ? pnpmPackages(read('pnpm-workspace.yaml')) : Array.isArray(listed) ? listed : [];
  const hit = (list) => list.flatMap(braces).some((p) => glob(p).test(dir));
  return hit(patterns.filter((p) => !p.startsWith('!'))) && !hit(patterns.filter((p) => p.startsWith('!')).map((p) => p.slice(1)));
}

export const resultsFile = (tempDir) => join(tempDir, 'apps.json');

export function readResults(tempDir) {
  try {
    return JSON.parse(readFileSync(resultsFile(tempDir), 'utf8'));
  } catch {
    return []; // none yet, or cut off by a cancelled job: the email must still go out
  }
}

export function writeResults(tempDir, results) {
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(resultsFile(tempDir), JSON.stringify(results));
}

// For lint-build.sh: `apps.mjs dirs` prints the app folders, one per line; `apps.mjs member <dir>` exits 0 for a
// workspace member of the project in the current folder.
if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  if (process.argv[2] === 'member') process.exit(isWorkspaceMember(process.cwd(), process.argv[3] ?? '') ? 0 : 1);
  try {
    console.log([...new Set((parseApps(process.env) ?? []).map((a) => a.dir))].join('\n'));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
