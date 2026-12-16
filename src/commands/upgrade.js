import { existsSync, readdirSync, readFileSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { buildBundle, installFiles } from '../lib/templates.js';
import { repoRootProblem } from '../lib/git.js';
import { parseStepYaml } from '../../templates/runtime/mini-yaml.mjs';

// 0.2 saved custom steps as "phase: test" and skipped them after a failure; now every test step runs.
function unplacedTests(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /\.ya?ml$/i.test(f)).sort().filter((f) => {
    try {
      const o = parseStepYaml(readFileSync(join(dir, f), 'utf8'), f);
      return o.phase === 'test' && o.after === undefined;
    } catch {
      return false; // the config check reports broken files
    }
  });
}

export const CLI_VERSION = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

// <0, 0 or >0 like a sort comparator; null when either side is not a plain dotted number (unknown: never block on it)
export function compareVersions(a, b) {
  const parse = (v) => (/^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null);
  const [x, y] = [parse(a.trim()), parse(b.trim())];
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

export default async function upgrade({ flags = {}, cwd, io, deps = {} }) {
  const problem = repoRootProblem(cwd, deps.exec);
  if (problem) {
    io.err(`${problem}\n`);
    return 1;
  }
  if (!existsSync(join(cwd, '.dokstage/VERSION'))) {
    io.err('dokstage is not installed here (no .dokstage/VERSION). Run: dokstage init\n');
    return 1;
  }
  const installed = readFileSync(join(cwd, '.dokstage/VERSION'), 'utf8').trim();
  if (!flags.force && compareVersions(installed, CLI_VERSION) > 0) {
    io.err(`The files here come from dokstage ${installed}, but this CLI is ${CLI_VERSION}. Update the CLI (npx dokstage@latest upgrade), or pass --force to downgrade.\n`);
    return 1;
  }
  // buildBundle never includes .dokstage/steps/*, so user step files are untouched.
  let bundle;
  let written;
  try {
    bundle = buildBundle();
    ({ written } = installFiles({ targetDir: cwd, files: bundle, force: true }));
  } catch (e) {
    io.err(`${e.message}\n`);
    return 1;
  }
  for (const f of written) io.out(`updated ${f}\n`);
  const shipped = new Set(bundle.map((f) => f.dest));
  const dir = join(cwd, '.dokstage');
  for (const f of readdirSync(dir).sort()) {
    if (!shipped.has(`.dokstage/${f}`) && lstatSync(join(dir, f)).isFile()) io.out(`note: dokstage no longer uses .dokstage/${f}; delete it unless you added it yourself\n`);
  }
  const unplaced = unplacedTests(join(cwd, '.dokstage/steps'));
  if (unplaced.length) io.out(`\nnote: these steps are checks, so they now run even when another check fails: ${unplaced.join(', ')}\nif one changes something (a database, a deployment), run: dokstage move <name> --after=checks\n`);
  io.out('review the diff and commit it\n');
  return 0;
}
