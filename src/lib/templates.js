import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

const TEMPLATES = new URL('../../templates/', import.meta.url);
const read = (rel) => readFileSync(new URL(rel, TEMPLATES), 'utf8');

export function renderTemplate(text, versions) {
  return text.replace(/\{\{(action|image|tool):([\w./-]+)\}\}/g, (_, kind, key) => {
    const v = versions[`${kind}s`]?.[key];
    if (!v) throw new Error(`No pinned version for ${kind}:${key} in versions.json`);
    return kind === 'action' ? `${key}@${v}` : v;
  });
}

// A hostile repo could point .dokstage or .github at a folder elsewhere (or make the workflow a symlink to a
// file elsewhere); never write through a symlink that leaves the repository.
function assertInside(root, p, dest) {
  let probe = dirname(p);
  while (!existsSync(probe) && probe !== dirname(probe)) probe = dirname(probe);
  const real = (realpathSync.native ?? realpathSync)(probe);
  const prefix = root.endsWith(sep) ? root : root + sep; // a drive root such as C:\\ already ends in a separator
  if (real !== root && !real.startsWith(prefix)) throw new Error(`Refusing to write ${dest}: ${probe} is a symlink that leaves the repository`);
  if (lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Refusing to write ${dest}: it is a symlink`);
}

export function installFiles({ targetDir, files, force }) {
  const written = [];
  const skipped = [];
  const root = (realpathSync.native ?? realpathSync)(targetDir);
  // check every destination first, so an unsafe one cannot leave a half-written install
  for (const { dest } of files) assertInside(root, join(targetDir, dest), dest);
  for (const { dest, content } of files) {
    const p = join(targetDir, dest);
    if (existsSync(p) && !force) {
      skipped.push(dest);
      continue;
    }
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content.replace(/\r\n/g, '\n')); // a Windows checkout may have turned the templates into CRLF, which bash cannot run
    written.push(dest);
  }
  return { written, skipped };
}

// Everything dokstage manages inside a target repo (never includes user step files).
export function buildBundle() {
  const versions = JSON.parse(read('versions.json'));
  const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const runtime = readdirSync(new URL('runtime/', TEMPLATES)).sort().map((f) => ({ dest: `.dokstage/${f}`, content: read(`runtime/${f}`) }));
  return [
    { dest: '.github/workflows/dokstage-staging.yml', content: renderTemplate(read('workflow/dokstage-staging.yml'), versions) },
    ...runtime,
    { dest: '.dokstage/VERSION', content: `${version}\n` },
  ];
}
