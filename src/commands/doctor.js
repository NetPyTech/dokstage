import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient as defaultCreateClient } from '../../templates/runtime/dokploy.mjs';
import { parseApps } from '../../templates/runtime/apps.mjs';
import { StepFileError } from '../../templates/runtime/mini-yaml.mjs';
import { loadSteps } from '../../templates/runtime/steps.mjs';
import { createGh, defaultExec, isGithubHostedLabel } from '../lib/github.js';
import { findBrokenGitlinks, gitlinkFix } from '../lib/git.js';
import { CLI_VERSION, compareVersions } from './upgrade.js';

const REQUIRED_SECRETS = ['DOKPLOY_URL', 'DOKPLOY_API_KEY', 'DOKPLOY_APPLICATION_ID'];
const REQUIRED_VARIABLES = ['STAGING_BRANCH', 'HEALTH_URL'];

export async function runChecks({ cwd, env, flags = {}, deps = {} }) {
  const checks = [];
  const add = (name, ok, detail = '', skipped = false) => checks.push({ name, ok, detail, skipped });
  const gh = deps.gh ?? createGh();
  const exec = deps.exec ?? defaultExec;

  add('dokstage installed', existsSync(join(cwd, '.dokstage/VERSION')) && existsSync(join(cwd, '.github/workflows/dokstage-staging.yml')), 'run: dokstage init');
  if (existsSync(join(cwd, '.dokstage/VERSION'))) {
    const installed = readFileSync(join(cwd, '.dokstage/VERSION'), 'utf8').trim();
    const fix = compareVersions(installed, CLI_VERSION) > 0 ? 'update the CLI (npx dokstage@latest doctor)' : 'run dokstage upgrade';
    add('installed files match this CLI', installed === CLI_VERSION, `installed ${installed}, this CLI is ${CLI_VERSION}: ${fix}`);
  }

  let repo = null;
  try {
    ({ repo } = gh.assertReady(cwd));
  } catch (e) {
    add('GitHub access', false, e.message);
  }

  let runner = 'ubuntu-latest';
  let apps = null;
  let multi = false;
  if (repo) {
    try {
      const secs = gh.listSecrets(repo);
      const have = new Set(secs);
      const varList = gh.listVariables(repo);
      const vars = new Set(varList);
      multi = vars.has('DOKPLOY_APPS');
      if (multi) {
        try {
          apps = parseApps({ DOKPLOY_APPS: gh.getVariable(repo, 'DOKPLOY_APPS') });
          add('variable DOKPLOY_APPS', !!apps, apps ? '' : 'empty or unreadable; re-run dokstage init');
        } catch (e) {
          add('variable DOKPLOY_APPS', false, e.message);
        }
        const workflow = join(cwd, '.github/workflows/dokstage-staging.yml');
        if (existsSync(workflow) && !readFileSync(workflow, 'utf8').includes('DOKPLOY_APPS')) add('workflow supports several apps', false, 'run: dokstage upgrade');
      }
      for (const n of REQUIRED_SECRETS.filter((s) => !(multi && s === 'DOKPLOY_APPLICATION_ID'))) {
        if (have.has(n)) add(`secret ${n}`, true, '');
        else if (secs.partial) add(`secret ${n}`, true, 'skipped: not found, and org-level secrets could not be read, so it could not be verified', true);
        else add(`secret ${n}`, false, 'missing; set it in GitHub or re-run dokstage init');
      }
      for (const n of REQUIRED_VARIABLES.filter((v) => !(multi && v === 'HEALTH_URL'))) {
        if (vars.has(n)) add(`variable ${n}`, true, '');
        else if (varList.partial) add(`variable ${n}`, true, 'skipped: not found, and org-level variables could not be read, so it could not be verified', true);
        else add(`variable ${n}`, false, 'missing; set it in GitHub or re-run dokstage init');
      }
      if (vars.has('STAGING_RUNNER')) runner = gh.getVariable(repo, 'STAGING_RUNNER') || runner;
    } catch (e) {
      add('GitHub secrets/variables', false, e.message);
    }
  }

  if (env.DOKPLOY_URL && env.DOKPLOY_API_KEY) {
    try {
      const list = await (deps.createClient ?? defaultCreateClient)({ baseUrl: env.DOKPLOY_URL, apiKey: env.DOKPLOY_API_KEY }).listApps();
      add('Dokploy reachable', true, `${list.length} application(s)`);
      if (multi) {
        for (const app of apps ?? []) add(`Dokploy application ${app.name}`, list.some((a) => a.applicationId === app.id), 'not found in Dokploy; re-run dokstage init');
      } else if (!env.DOKPLOY_APPLICATION_ID) {
        add('Dokploy application id', true, 'skipped: the stored secret cannot be read back; export DOKPLOY_APPLICATION_ID to verify it still exists', true);
      } else {
        const found = list.some((a) => a.applicationId === env.DOKPLOY_APPLICATION_ID);
        add('Dokploy application id', found, found ? '' : 'not found in Dokploy');
      }
    } catch (e) {
      add('Dokploy reachable', false, e.message);
    }
  } else {
    add('Dokploy check', true, `skipped: set DOKPLOY_URL and DOKPLOY_API_KEY${multi ? '' : ' (and DOKPLOY_APPLICATION_ID)'} in your shell to check Dokploy`, true);
  }

  if (!isGithubHostedLabel(runner) && repo && !flags['skip-runner-check']) {
    try {
      const list = gh.listRunners(repo);
      const wanted = runner.toLowerCase();
      const matching = list.filter((x) => x.labels.some((l) => l.toLowerCase() === wanted));
      const online = matching.find((x) => x.status === 'online');
      if (online) add(`runner "${runner}"`, true, '');
      else if (!matching.length && list.partial) add(`runner "${runner}"`, true, 'skipped: no listable runner has this label and org-level runners could not be read, so it could not be verified', true);
      else if (!matching.length) add(`runner "${runner}"`, false, 'no runner has this label; see Docs/SETUP.md');
      else add(`runner "${runner}"`, false, `${matching.map((m) => `${m.name} is ${m.status}`).join(', ')}`);
    } catch (e) {
      add(`runner "${runner}"`, false, e.message);
    }
  }
  if (flags['on-runner']) add('docker (this machine)', exec('docker', ['info']).status === 0, 'docker info failed; the scanners need Docker on the runner');
  else if (!isGithubHostedLabel(runner)) add('docker', true, 'skipped: this checks the machine doctor runs on; run `dokstage doctor --on-runner` on the runner machine to verify Docker', true);

  const broken = findBrokenGitlinks(cwd, exec);
  if (broken.failed) add('git submodule entries', true, 'skipped: git ls-files failed, so nested repositories could not be checked', true);
  else add('git submodule entries', broken.length === 0, broken.length ? `gitlink without .gitmodules breaks actions/checkout: ${gitlinkFix(broken)} (and add it to .gitignore)` : '');

  try {
    const n = loadSteps(join(cwd, '.dokstage/steps')).length;
    add('step files', true, `${n} step(s)`);
  } catch (e) {
    if (!(e instanceof StepFileError)) throw e;
    add('step files', false, e.message);
  }
  return checks;
}

export default async function doctor(ctx) {
  const checks = await runChecks(ctx);
  for (const c of checks) {
    const tag = c.skipped ? 'skip' : c.ok ? 'ok  ' : 'FAIL';
    ctx.io.out(`${tag} ${c.name}${c.detail && (!c.ok || c.skipped || c.name === 'Dokploy reachable' || c.name === 'step files') ? ` - ${c.detail}` : ''}\n`);
  }
  return checks.every((c) => c.ok) ? 0 : 1;
}
