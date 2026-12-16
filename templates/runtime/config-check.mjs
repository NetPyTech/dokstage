#!/usr/bin/env node
// Verifies the repository secrets/variables the pipeline needs before any scanner runs.
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isHttpUrl, parseApps, resultsFile } from './apps.mjs';
import { stateDir } from './state-dir.mjs';
import { loadSteps } from './steps.mjs';
import { recordsFile } from './stage.mjs';
import { StepFileError } from './mini-yaml.mjs';

export { isHttpUrl };

export function checkConfig(env) {
  const errors = [];
  const warnings = [];
  const need = (name, hint) => {
    if (!env[name]) errors.push(`Missing ${name} - ${hint}`);
  };
  need('STAGING_BRANCH', 'repository variable; the branch that deploys to staging');
  const multi = !!String(env.DOKPLOY_APPS ?? '').trim();
  let count = 1;
  if (multi) {
    try {
      count = parseApps(env).length;
    } catch (e) {
      errors.push(e.message);
    }
  } else need('HEALTH_URL', 'repository variable; URL probed after deploy');
  // apps deploy one after another, each with its own DEPLOY_TIMEOUT_MINUTES
  const minutes = env.DEPLOY_TIMEOUT_MINUTES ? Number(env.DEPLOY_TIMEOUT_MINUTES) : 15;
  // same rule as wait-deploy, caught here before the scans and any `after: checks` step run
  if (env.DEPLOY_TIMEOUT_MINUTES && !(Number.isFinite(minutes) && minutes > 0)) errors.push(`DEPLOY_TIMEOUT_MINUTES must be a positive number of minutes (got "${env.DEPLOY_TIMEOUT_MINUTES}")`);
  const total = count * minutes;
  if (Number.isFinite(minutes) && minutes > 0 && total >= 45) {
    warnings.push(count > 1
      ? `${count} apps deploy one after another with DEPLOY_TIMEOUT_MINUTES=${minutes} each, so the deploys alone could take up to ${total} minutes and the whole job is stopped after 60; set DEPLOY_TIMEOUT_MINUTES lower or split the apps`
      : `DEPLOY_TIMEOUT_MINUTES=${minutes}, so the deploy alone could take up to ${total} minutes and the whole job is stopped after 60; set DEPLOY_TIMEOUT_MINUTES lower`);
  }
  need('DOKPLOY_URL', 'repository secret; your Dokploy base URL');
  need('DOKPLOY_API_KEY', 'repository secret; Dokploy > Settings > Profile > API/CLI');
  if (!multi) need('DOKPLOY_APPLICATION_ID', 'repository secret; run: npx dokstage dokploy id <project> <app>');
  // HEALTH_URL is a plain variable and safe to echo; DOKPLOY_URL is a secret and this message is emailed, so it is not.
  if (env.HEALTH_URL && !isHttpUrl(env.HEALTH_URL)) errors.push(`HEALTH_URL must be a full http:// or https:// URL (got "${env.HEALTH_URL}")`);
  if (env.DOKPLOY_URL && !isHttpUrl(env.DOKPLOY_URL)) errors.push('DOKPLOY_URL must be a full http:// or https:// URL (the value is not shown because it is a secret)');
  if (/^http:\/\//i.test(env.DOKPLOY_URL ?? '')) warnings.push('DOKPLOY_URL uses http://, so the Dokploy API key is sent unencrypted (in clear text) on every deploy');
  return { errors, warnings };
}

export function runConfigCheck(env, log = console.log, stepsDir = '.dokstage/steps') {
  const { errors, warnings } = checkConfig(env);
  try {
    loadSteps(stepsDir); // a broken step file stops the run here, not half way through
  } catch (e) {
    if (!(e instanceof StepFileError)) throw e;
    errors.push(e.message);
  }
  for (const w of warnings) log(`::warning::${w}`);
  for (const e of errors) log(`::error::${e}`);
  return errors.length ? 1 : 0;
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // never email an earlier run's app list or stage results
  for (const f of [resultsFile(stateDir(process.env)), recordsFile(stateDir(process.env))]) rmSync(f, { force: true });
  process.exit(runConfigCheck(process.env));
}
