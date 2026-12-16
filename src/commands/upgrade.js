import { existsSync, readdirSync, readFileSync } from 'node:fs';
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

export default async function upgrade({ cwd, io, deps = {} }) {
  const problem = repoRootProblem(cwd, deps.exec);
  if (problem) {
    io.err(`${problem}\n`);
    return 1;
  }
  if (!existsSync(join(cwd, '.dokstage/VERSION'))) {
    io.err('dokstage is not installed here (no .dokstage/VERSION). Run: dokstage init\n');
    return 1;
  }
  // buildBundle never includes .dokstage/steps/*, so user step files are untouched.
  let written;
  try {
    ({ written } = installFiles({ targetDir: cwd, files: buildBundle(), force: true }));
  } catch (e) {
    io.err(`${e.message}\n`);
    return 1;
  }
  for (const f of written) io.out(`updated ${f}\n`);
  const unplaced = unplacedTests(join(cwd, '.dokstage/steps'));
  if (unplaced.length) io.out(`\nnote: these steps are checks, so they now run even when another check fails: ${unplaced.join(', ')}\nif one changes something (a database, a deployment), run: dokstage move <name> --after=checks\n`);
  io.out('review the diff and commit it\n');
  return 0;
}
