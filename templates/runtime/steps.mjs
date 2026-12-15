import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseStepYaml, StepFileError } from './mini-yaml.mjs';

export const PHASES = ['test', 'pre-deploy', 'post-deploy'];
const KEYS = ['name', 'phase', 'required', 'secrets', 'run'];

export function loadSteps(dir) {
  if (!existsSync(dir)) return [];
  const steps = readdirSync(dir)
    .filter((f) => /\.ya?ml$/i.test(f))
    .sort()
    .map((file) => {
      let text;
      try {
        text = readFileSync(join(dir, file), 'utf8');
      } catch (e) {
        throw new StepFileError(file, 1, `cannot read step file: ${e.message}`);
      }
      const o = parseStepYaml(text, file);
      const line = (k) => o.$lines[k] ?? 1;
      for (const k of Object.keys(o)) {
        if (!KEYS.includes(k)) throw new StepFileError(file, line(k), `unknown key "${k}" (allowed: ${KEYS.join(', ')})`);
      }
      if (!PHASES.includes(o.phase)) {
        throw new StepFileError(file, line('phase'), `unknown phase '${o.phase ?? ''}' (use ${PHASES.join(', ')})`);
      }
      if (o.required !== undefined && typeof o.required !== 'boolean') throw new StepFileError(file, line('required'), 'required must be true or false');
      const secrets = o.secrets ?? [];
      if (!Array.isArray(secrets) || secrets.some((s) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(s))) {
        throw new StepFileError(file, line('secrets'), 'secrets must be a list of names like [MY_SECRET]');
      }
      if (typeof o.run !== 'string') throw new StepFileError(file, 1, 'run is required (use "run: |")');
      if (!o.run.split('\n').some((l) => l.trim() && !l.trim().startsWith('#'))) {
        throw new StepFileError(file, line('run'), 'run is empty — write your commands (comments only)');
      }
      return { file, name: String(o.name || file.replace(/\.ya?ml$/i, '')), phase: o.phase, required: o.required ?? true, secrets, run: o.run };
    });
  return steps.sort((a, b) => PHASES.indexOf(a.phase) - PHASES.indexOf(b.phase) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

export function runPhase({ steps, phase, secrets = {}, env = {}, spawn = spawnSync, log = () => {} }) {
  const results = [];
  let ok = true;
  for (const step of steps.filter((s) => s.phase === phase)) {
    const fail = step.required ? 'failed' : 'warned';
    const missing = step.secrets.filter((s) => !Object.hasOwn(secrets, s));
    let status = 'passed';
    if (missing.length) {
      log(`${step.file}: missing secret(s) ${missing.join(', ')}`);
      status = fail;
    } else {
      const childEnv = { ...env };
      delete childEnv.DOKSTAGE_SECRETS;
      for (const s of step.secrets) childEnv[s] = secrets[s];
      log(`▶ ${step.name} (${step.file})`);
      const r = spawn('bash', ['-eo', 'pipefail', '-c', step.run], { env: childEnv, stdio: 'inherit' });
      if (r.error) log(`${step.file}: could not start bash: ${r.error.message}`);
      if (r.status !== 0) {
        status = fail;
        log(status === 'failed' ? `✖ ${step.file} failed (exit ${r.status ?? r.signal})` : `::warning::${step.file} failed (exit ${r.status ?? r.signal}), not required, so the pipeline continues`);
      }
    }
    results.push({ file: step.file, status });
    if (status === 'failed') {
      ok = false;
      break;
    }
  }
  return { ok, results };
}
