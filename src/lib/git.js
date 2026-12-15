import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { defaultExec } from './exec.js';

// A gitlink (mode 160000) with no .gitmodules entry is a nested repo committed by mistake;
// actions/checkout's cleanup fails on it ("No url found for submodule path ...").
export function findBrokenGitlinks(cwd, exec = defaultExec) {
  const r = exec('git', ['ls-files', '-s'], { cwd });
  // `failed` lets callers say "could not check" instead of treating a git error as "all clear"
  if (r.status !== 0) return Object.assign([], { failed: true });
  const gitlinks = String(r.stdout ?? '').split('\n').map((l) => /^160000 \S+ \d\t(.+)$/.exec(l)?.[1]).filter(Boolean);
  const file = join(cwd, '.gitmodules');
  const declared = existsSync(file) ? [...readFileSync(file, 'utf8').matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]) : [];
  return Object.assign(gitlinks.filter((p) => !declared.includes(p)), { failed: false });
}

const shellQuote = (p) => (/^[\w./@+=][\w./@+=-]*$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);
export const gitlinkFix = (paths) => paths.map((p) => `git rm --cached -- ${shellQuote(p)}`).join(' && ');

const real = (p) => {
  try {
    // .native returns the real on-disk casing on Windows/macOS, so `cd c:\\repo` equals `C:/repo`
    return (realpathSync.native ?? realpathSync)(p);
  } catch {
    return resolve(p);
  }
};

// GitHub only reads workflows from the repository root. Returns a one-line problem, or null when fine
// (or when this is not a git work tree at all, which other checks report).
export function repoRootProblem(cwd, exec = defaultExec) {
  const r = exec('git', ['rev-parse', '--show-toplevel'], { cwd });
  const top = r.status === 0 ? String(r.stdout ?? '').trim() : '';
  if (!top || real(top) === real(cwd)) return null;
  return `Run dokstage from the repository root (${top}); GitHub only reads workflows from there, and you are in ${resolve(cwd)}`;
}
