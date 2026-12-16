#!/usr/bin/env node
// usage: node .dokstage/run-steps.mjs --after=<position>   runs the user's steps for that place in the pipeline
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { StepFileError } from './mini-yaml.mjs';
import { POSITIONS, loadSteps, runSlot } from './steps.mjs';
import { runStage, secretValuesFrom } from './stage.mjs';
import { stateDir } from './state-dir.mjs';

export async function main(argv, env) {
  const arg = (k, d) => argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
  const slot = arg('after');
  const dir = arg('dir', '.dokstage/steps');
  if (!POSITIONS.some((p) => p.id === slot)) {
    console.error(`--after must be one of: ${POSITIONS.map((p) => p.id).join(', ')} (got ${slot === undefined ? 'nothing' : `"${slot}"`})`);
    return 1;
  }
  let secrets = {};
  try {
    secrets = JSON.parse(env.DOKSTAGE_SECRETS || '{}');
  } catch {
    console.error('DOKSTAGE_SECRETS is not valid JSON');
    return 1;
  }
  // each step is a stage of its own, so the log and the email name it
  const run = async (step, childEnv, missing) => {
    const [cmd, args] = missing.length
      ? [process.execPath, ['-e', 'console.error(process.argv[1]); process.exit(1)', `${step.file}: missing secret(s) ${missing.join(', ')}`]]
      : ['bash', ['-eo', 'pipefail', '-c', step.run]];
    const code = await runStage(step.name, cmd, args, { tempDir: stateDir(env), id: `step:${step.file}`, env: childEnv, redact: secretValuesFrom(env) });
    if (code !== 0) console.log(`::error::✖ ${step.file} failed (exit ${code})`);
    return code;
  };
  // a cancel stops the running step (stage.mjs passes the signal on) and must not start the next one
  let cancelled = false;
  const cancel = () => (cancelled = true);
  const signals = ['SIGINT', 'SIGTERM'];
  for (const s of signals) process.on(s, cancel);
  try {
    const { ok } = await runSlot({ steps: loadSteps(dir), slot, secrets, env, run, stopped: () => cancelled });
    return cancelled ? 130 : ok ? 0 : 1;
  } catch (e) {
    if (e instanceof StepFileError) {
      console.error(e.message);
      return 1;
    }
    throw e;
  } finally {
    for (const s of signals) process.off(s, cancel);
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exit(await main(process.argv.slice(2), process.env));
}
