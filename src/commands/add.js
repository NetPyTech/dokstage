import { join } from 'node:path';
import { installFiles } from '../lib/templates.js';
import { renderStep, validateStepName } from '../lib/steps.js';
import { repoRootProblem } from '../lib/git.js';

export default async function add({ positional, cwd, io, deps = {} }) {
  const [name] = positional;
  const problem = repoRootProblem(cwd, deps.exec);
  if (problem) {
    io.err(`${problem}\n`);
    return 1;
  }
  try {
    validateStepName(name);
  } catch (e) {
    io.err(`${e.message}\n`);
    return 1;
  }
  const dest = `.dokstage/steps/${name}.yml`;
  try {
    const { skipped } = installFiles({ targetDir: cwd, files: [{ dest, content: renderStep(name, { dir: cwd }) }], force: false });
    if (skipped.length) {
      io.err(`${join(cwd, dest)} already exists; edit it instead\n`);
      return 1;
    }
  } catch (e) {
    io.err(`${e.message}\n`);
    return 1;
  }
  io.out(`created ${join(cwd, dest)}\nedit the "run:" section, then commit it; the pipeline picks it up automatically\n`);
  return 0;
}
