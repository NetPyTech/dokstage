import { existsSync, readFileSync } from 'node:fs';
import { detectMigrationTool, detectTestCommand } from './detect.js';

const TEMPLATES = new URL('../../templates/steps/', import.meta.url);
const PHASE_BY_NAME = { test: 'test', e2e: 'test', migrate: 'pre-deploy', seed: 'post-deploy', smoke: 'post-deploy' };

export const phaseFor = (name) => (Object.hasOwn(PHASE_BY_NAME, name) ? PHASE_BY_NAME[name] : 'test');

export function validateStepName(name) {
  if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    throw new Error(`Invalid step name "${name ?? ''}": use lowercase letters, digits and dashes (e.g. "migrate")`);
  }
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

export function renderStep(name, { dir }) {
  const specific = new URL(`${name}.yml`, TEMPLATES);
  const text = readFileSync(existsSync(specific) ? specific : new URL('generic.yml', TEMPLATES), 'utf8');
  return text.replaceAll('{{NAME}}', name).replace('{{HINT}}', () => hintFor(name, dir).join('\n  ')).replace(/^phase: .*$/m, `phase: ${phaseFor(name)}`);
}
