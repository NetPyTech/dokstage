import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectMigrationTool, detectTestCommand } from './detect.js';
import { DEFAULT_AFTER, POSITIONS } from '../../templates/runtime/steps.mjs';

const TEMPLATES = new URL('../../templates/steps/', import.meta.url);
const PHASE_BY_NAME = { test: 'test', e2e: 'test', migrate: 'pre-deploy', seed: 'post-deploy', smoke: 'post-deploy' };

// A name such as migrate-backend or seed-demo must not land among the checks, which run even when something failed.
export function phaseFor(name) {
  if (Object.hasOwn(PHASE_BY_NAME, name)) return PHASE_BY_NAME[name];
  if (/migrat/.test(name)) return 'pre-deploy';
  return /(^|[-_])(seed(s|ing)?|smoke)([-_]|$)/.test(name) ? 'post-deploy' : 'test';
}

export function validateStepName(name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(`Invalid step name "${name ?? ''}": use lowercase letters, digits and dashes (e.g. "migrate")`);
  }
  if (POSITIONS.some((p) => p.id === name)) throw new Error(`"${name}" is the name of a pipeline position; pick another step name`);
}

function hintFor(name, dir) {
  if (name === 'migrate') {
    const m = detectMigrationTool(dir);
    return m ? [`# detected: ${m.evidence}`, `# ${m.command}`] : ['# TODO: write your migration command'];
  }
  if (name === 'test') {
    const t = detectTestCommand(dir);
    return [t ? `# ${t}` : '# TODO: write your test command'];
  }
  return ['# TODO: write your commands'];
}

export function renderStep(name, { dir, phase = phaseFor(name), after = DEFAULT_AFTER[phase] }) {
  const specific = new URL(`${name}.yml`, TEMPLATES);
  const text = readFileSync(existsSync(specific) ? specific : new URL('generic.yml', TEMPLATES), 'utf8');
  return text.replaceAll('{{NAME}}', name).replace('{{HINT}}', () => hintFor(name, dir).join('\n  ')).replace(/^phase: .*$/m, () => `phase: ${phase}\nafter: ${after}`);
}

// An older installed pipeline rejects the "after" key, so never write it there.
export function positionsProblem(cwd) {
  const runner = join(cwd, '.dokstage/steps.mjs');
  return existsSync(runner) && !readFileSync(runner, 'utf8').includes('POSITIONS')
    ? 'The installed pipeline is older and cannot place steps. Run `dokstage upgrade` first.'
    : null;
}

// Everywhere a step can go, in pipeline order: the fixed positions and, behind each, the steps already there.
// "exclude" is the step being moved; it and whatever runs behind it cannot be its own destination.
export function choices(steps, exclude) {
  const behind = new Set(exclude ? [exclude] : []);
  for (const s of steps) if (behind.has(s.after)) behind.add(s.id);
  return POSITIONS.flatMap((p) => [
    { key: p.id, phase: p.phase, label: p.label },
    // a step named like a position cannot be followed: its name would mean the position
    ...steps.filter((s) => s.slot === p.id && !behind.has(s.id) && !POSITIONS.some((x) => x.id === s.id)).map((s) => ({ key: s.id, phase: s.phase, label: `after your step "${s.id}"` })),
  ]);
}

// --after=, else ask (on a terminal), else the fallback. Returns a choice or { error }.
export async function pickPosition({ list, flag, io, interactive, fallback }) {
  let answer = flag;
  if (answer === true || answer === '') return { error: '--after needs a value, for example --after=checks' };
  if (answer === undefined && interactive) {
    list.forEach((c, i) => io.out(`  ${i + 1}) ${c.label}  [${c.key}]${c.phase === 'test' ? '' : ' (only if everything before passed)'}\n`));
    answer = await io.prompt('Where should it run? (number or name)', { default: fallback });
  }
  answer ||= fallback;
  if (!answer) return { error: `say where it should run: --after=<${list.map((c) => c.key).join('|')}>` };
  const found = list.find((c) => c.key === answer) ?? list[/^\d+$/.test(answer) ? Number(answer) - 1 : -1];
  return found ?? { error: `unknown position "${answer}" (use ${list.map((c) => c.key).join(', ')})` };
}

export const runsDespiteFailures = (name) => `note: "${name}" now runs among the checks, so it runs even when other checks fail\n`;
