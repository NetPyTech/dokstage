import { join } from 'node:path';
import { StepFileError } from '../../templates/runtime/mini-yaml.mjs';
import { loadSteps, pipelinePlan } from '../../templates/runtime/steps.mjs';
import { repoRootProblem } from '../lib/git.js';

const KIND = { test: 'check', 'pre-deploy': 'only if all checks pass', 'post-deploy': 'after deploy' };

export default async function steps({ cwd, io, deps = {} }) {
  const problem = repoRootProblem(cwd, deps.exec);
  if (problem) {
    io.err(`${problem}\n`);
    return 1;
  }
  try {
    // draft first, so a freshly added step (comments only in run:) still shows where it runs
    const list = loadSteps(join(cwd, '.dokstage/steps'), { draft: true });
    for (const s of pipelinePlan(list)) io.out(s.step ? `+ ${s.name}  (${s.step.file}, ${KIND[s.step.phase]})\n` : `  ${s.name}\n`);
    if (!list.length) io.out('(none) of your own steps yet: dokstage add <name>\n');
    loadSteps(join(cwd, '.dokstage/steps')); // what the pipeline itself accepts
    return 0;
  } catch (e) {
    if (!(e instanceof StepFileError)) throw e;
    io.err(`${e.message}\n`);
    return 1;
  }
}
