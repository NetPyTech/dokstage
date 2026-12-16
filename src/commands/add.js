import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { installFiles } from '../lib/templates.js';
import { choices, phaseFor, pickPosition, positionsProblem, renderStep, runsDespiteFailures, validateStepName } from '../lib/steps.js';
import { repoRootProblem } from '../lib/git.js';
import { DEFAULT_AFTER, loadSteps } from '../../templates/runtime/steps.mjs';

export default async function add({ positional, flags = {}, cwd, io, deps = {} }) {
  const [name] = positional;
  const fail = (message) => {
    io.err(`${message}\n`);
    return 1;
  };
  const problem = repoRootProblem(cwd, deps.exec) ?? positionsProblem(cwd);
  if (problem) return fail(problem);
  try {
    validateStepName(name);
  } catch (e) {
    return fail(e.message);
  }
  const dest = `.dokstage/steps/${name}.yml`;
  const taken = [dest, `.dokstage/steps/${name}.yaml`].find((f) => existsSync(join(cwd, f)));
  if (taken) return fail(`${join(cwd, taken)} already exists; edit it instead (or: dokstage move ${name})`);
  try {
    const list = choices(loadSteps(join(cwd, '.dokstage/steps'), { draft: true }), name);
    const usual = phaseFor(name);
    const at = await pickPosition({ list, flag: flags.after, io, interactive: deps.isTTY ?? process.stdin.isTTY, fallback: DEFAULT_AFTER[usual] });
    if (at.error) return fail(at.error);
    installFiles({ targetDir: cwd, files: [{ dest, content: renderStep(name, { dir: cwd, phase: at.phase, after: at.key }) }], force: false });
    if (usual !== 'test' && at.phase === 'test') io.err(runsDespiteFailures(name));
  } catch (e) {
    return fail(e.message);
  }
  io.out(`created ${join(cwd, dest)}\nthe pipeline refuses this step until its "run:" section has real commands, so edit it before you push; then commit it and the pipeline picks it up automatically\n`);
  return 0;
}
