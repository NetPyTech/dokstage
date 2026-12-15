#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { StepFileError } from './mini-yaml.mjs';
import { PHASES, loadSteps, runPhase } from './steps.mjs';

export function main(argv, env) {
  const arg = (k, d) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
  const phase = arg('phase');
  const dir = arg('dir', '.dokstage/steps');
  if (!PHASES.includes(phase)) {
    console.error(`--phase must be one of: ${PHASES.join(', ')} (got ${phase === undefined ? 'nothing' : `"${phase}"`})`);
    return 1;
  }
  let secrets = {};
  try {
    secrets = JSON.parse(env.DOKSTAGE_SECRETS || '{}');
  } catch {
    console.error('DOKSTAGE_SECRETS is not valid JSON');
    return 1;
  }
  try {
    const { ok } = runPhase({ steps: loadSteps(dir), phase, secrets, env, log: (m) => console.log(m) });
    return ok ? 0 : 1;
  } catch (e) {
    if (e instanceof StepFileError) {
      console.error(e.message);
      return 1;
    }
    throw e;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2), process.env));
}
