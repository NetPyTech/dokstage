import { join } from 'node:path';
import { StepFileError } from '../../templates/runtime/mini-yaml.mjs';
import { loadSteps } from '../../templates/runtime/steps.mjs';
import { repoRootProblem } from '../lib/git.js';

export default async function steps({ cwd, io, deps = {} }) {
  const problem = repoRootProblem(cwd, deps.exec);
  if (problem) {
    io.err(`${problem}\n`);
    return 1;
  }
  try {
    const list = loadSteps(join(cwd, '.dokstage/steps'));
    if (!list.length) io.out('(none)\n');
    for (const s of list) io.out(`${s.phase.padEnd(11)} ${s.file}  ${s.name}\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof StepFileError)) throw e;
    io.err(`${e.message}\n`);
    return 1;
  }
}
