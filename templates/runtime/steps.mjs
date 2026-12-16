import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseStepYaml, StepFileError } from './mini-yaml.mjs';

export const PHASES = ['test', 'pre-deploy', 'post-deploy'];
const KEYS = ['name', 'phase', 'after', 'required', 'secrets', 'run'];

// Where a step can run, in pipeline order. The workflow has one slot per id. "test" steps are checks (they run even
// when something else failed); the others run only when everything before them passed.
export const POSITIONS = [
  { id: 'config-check', phase: 'test', label: 'after the config check' },
  { id: 'secrets-scan', phase: 'test', label: 'after the secrets scans' },
  { id: 'security-scans', phase: 'test', label: 'after the security scans' },
  { id: 'lint-build', phase: 'test', label: 'after lint and build' },
  { id: 'checks', phase: 'pre-deploy', label: 'after all checks pass, before the deploy' },
  { id: 'deploy', phase: 'post-deploy', label: 'after the deploy, before the health check' },
  { id: 'health-check', phase: 'post-deploy', label: 'after the health check' },
];
export const DEFAULT_AFTER = { test: 'lint-build', 'pre-deploy': 'checks', 'post-deploy': 'health-check' };
const isPosition = (id) => POSITIONS.some((p) => p.id === id);
// Names of steps that write to the database: they must not end up among the checks by accident.
export const changesData = (name) => /migrat|(^|[-_])seed(s|ing)?([-_]|$)/i.test(name);

const BUILTIN = {
  'config-check': ['Config check'],
  'secrets-scan': ['Secrets scan (Gitleaks)', 'Secrets scan (TruffleHog)'],
  'security-scans': ['Dependency scan (OSV-Scanner)', 'Semgrep report (WARNING/INFO, not blocking)', 'SAST (Semgrep)', 'Docker/IaC scan (Trivy)', 'Workflow security (zizmor)'],
  'lint-build': ['Lint, typecheck and build'],
  checks: [],
  deploy: ['Dokploy deploy'],
  'health-check': ['Health check'],
};

// Every stage and step in the order the workflow runs them.
export function pipelinePlan(steps) {
  return POSITIONS.flatMap((p) => [
    ...BUILTIN[p.id].map((name) => ({ id: name, name })),
    ...steps.filter((s) => s.slot === p.id).map((s) => ({ id: `step:${s.file}`, name: s.name, step: s })),
  ]);
}

// Puts each step into its position's slot, a step naming another one right behind it.
function arrange(steps) {
  const byId = new Map();
  for (const s of steps) {
    if (byId.has(s.id)) throw new StepFileError(s.file, 1, `two files are named "${s.id}" (${byId.get(s.id).file} and ${s.file}); keep one`);
    byId.set(s.id, s);
  }
  const followers = new Map();
  for (const s of steps) {
    const bad = (problem) => new StepFileError(s.file, s.line, problem);
    const position = POSITIONS.find((p) => p.id === s.after);
    const target = position ?? byId.get(s.after);
    if (!target) throw bad(`unknown position "${s.after}" (use ${POSITIONS.map((p) => p.id).join(', ')}, or the file name of another step without .yml)`);
    if (target.phase !== s.phase) throw bad(`after: ${s.after} is a "${target.phase}" position, but this step is phase: ${s.phase}`);
    const seen = new Set([s.id]);
    for (let next = s; !isPosition(next.after); ) {
      next = byId.get(next.after);
      if (!next) break; // reported when that step is checked
      if (seen.has(next.id)) throw bad(`after: ${s.after} goes round in a circle`);
      seen.add(next.id);
    }
    if (!followers.has(s.after)) followers.set(s.after, []);
    followers.get(s.after).push(s);
  }
  const out = [];
  const visit = (key, slot) => {
    for (const s of followers.get(key) ?? []) {
      s.slot = slot;
      out.push(s);
      if (!isPosition(s.id)) visit(s.id, slot);
    }
  };
  for (const p of POSITIONS) visit(p.id, p.id);
  return out;
}

// draft: also accept a step whose commands are not written yet (used when choosing positions).
export function loadSteps(dir, { draft = false } = {}) {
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
      if (o.required !== undefined && o.required !== true) throw new StepFileError(file, line('required'), 'every step must pass now: remove the "required" line');
      const secrets = o.secrets ?? [];
      if (!Array.isArray(secrets) || secrets.some((s) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(s))) {
        throw new StepFileError(file, line('secrets'), 'secrets must be a list of names like [MY_SECRET]');
      }
      if (typeof o.run !== 'string') throw new StepFileError(file, 1, 'run is required (use "run: |")');
      if (!draft && !o.run.split('\n').some((l) => l.trim() && !l.trim().startsWith('#'))) {
        throw new StepFileError(file, line('run'), 'run is empty — write your commands (comments only)');
      }
      const id = file.replace(/\.ya?ml$/i, '');
      // 0.2 wrote these as tests without "after:", when a test was still skipped after a failure
      if (!draft && o.phase === 'test' && o.after === undefined && changesData(id)) {
        throw new StepFileError(file, line('phase'), `"${id}" changes data, and a "test" step now runs even when other checks fail: run \`dokstage move ${id} --after=checks\`, or add "after: lint-build" to keep it among the checks`);
      }
      const after = o.after === undefined ? DEFAULT_AFTER[o.phase] : String(o.after);
      return { id, file, name: String(o.name || id), phase: o.phase, after, line: line('after'), secrets, run: o.run };
    });
  return arrange(steps);
}

// Runs one slot. run(step, env, missingSecrets) returns the exit code. A failed check does not hide the next one;
// a failed step that changes something stops the steps behind it.
export async function runSlot({ steps, slot, secrets = {}, env = {}, run, stopped = () => false }) {
  const results = [];
  let ok = true;
  for (const step of steps.filter((s) => s.slot === slot)) {
    if (stopped()) break; // the job was cancelled
    const childEnv = { ...env };
    delete childEnv.DOKSTAGE_SECRETS;
    const missing = step.secrets.filter((s) => !Object.hasOwn(secrets, s));
    for (const s of step.secrets) if (Object.hasOwn(secrets, s)) childEnv[s] = secrets[s];
    const status = (await run(step, childEnv, missing)) === 0 ? 'passed' : 'failed';
    results.push({ file: step.file, status });
    if (status === 'failed') {
      ok = false;
      if (step.phase !== 'test') break;
    }
  }
  return { ok, results };
}
