import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildBundle, installFiles } from '../lib/templates.js';
import { repoRootProblem } from '../lib/git.js';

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
  io.out('review the diff and commit it\n');
  return 0;
}
