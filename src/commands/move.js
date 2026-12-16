import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { choices, pickPosition, positionsProblem, runsDespiteFailures } from '../lib/steps.js';
import { repoRootProblem } from '../lib/git.js';
import { loadSteps } from '../../templates/runtime/steps.mjs';

export default async function move({ positional, flags = {}, cwd, io, deps = {} }) {
  const [name] = positional;
  const fail = (message) => {
    io.err(`${message}\n`);
    return 1;
  };
  const problem = repoRootProblem(cwd, deps.exec) ?? positionsProblem(cwd);
  if (problem) return fail(problem);
  const dir = join(cwd, '.dokstage/steps');
  try {
    const steps = loadSteps(dir, { draft: true });
    const step = steps.find((s) => s.id === name);
    if (!step) return fail(`no step "${name ?? ''}" (your steps: ${steps.map((s) => s.id).join(', ') || 'none'})`);
    const at = await pickPosition({ list: choices(steps, name), flag: flags.after, io, interactive: deps.isTTY ?? process.stdin.isTTY });
    if (at.error) return fail(at.error);
    const file = join(dir, step.file);
    const before = readFileSync(file, 'utf8');
    writeFileSync(file, before.replace(/^after:.*(\r?\n|$)/m, '').replace(/^phase:.*$/m, () => `phase: ${at.phase}\nafter: ${at.key}`));
    try {
      loadSteps(dir, { draft: true });
    } catch (e) {
      writeFileSync(file, before); // for example: a step behind this one cannot follow it into another phase
      return fail(`not moved: ${e.message}`);
    }
    if (step.phase !== 'test' && at.phase === 'test') io.err(runsDespiteFailures(name));
    io.out(`${name} now runs ${at.label}; commit the change\n`);
    return 0;
  } catch (e) {
    return fail(e.message);
  }
}
