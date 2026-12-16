#!/usr/bin/env node
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createClient, waitForDeploy } from './dokploy.mjs';
import { parseApps, writeResults } from './apps.mjs';
import { stateDir } from './state-dir.mjs';

// One app at a time in list order (so a backend can go first); the first failure leaves the rest untouched.
export async function runWaitDeploy(env, client, opts = {}) {
  const apps = parseApps(env);
  if (!apps) return deployOne(env, client, env.DOKPLOY_APPLICATION_ID, opts);
  const { log = console.log } = opts;
  const results = apps.map(({ name }) => ({ name, deploy: 'skipped' }));
  const save = () => writeResults(stateDir(env), results);
  save();
  for (const [i, app] of apps.entries()) {
    log(`\n== ${app.name}`);
    results[i].deploy = 'unfinished'; // what stays on record if the job is cancelled now
    save();
    let code = 1;
    try {
      code = await deployOne(env, client, app.id, opts);
    } catch (e) {
      log(`${app.name}: ${e.message}`);
    }
    results[i].deploy = code === 0 ? 'deployed' : 'failed';
    save();
    if (code !== 0) return code;
  }
  return 0;
}

async function deployOne(env, client, id, { log = console.log, sleep, intervalMs = 5000 } = {}) {
  if (!id) {
    log('Missing DOKPLOY_APPLICATION_ID');
    return 1;
  }
  const minutes = env.DEPLOY_TIMEOUT_MINUTES ? Number(env.DEPLOY_TIMEOUT_MINUTES) : 15;
  if (!Number.isFinite(minutes) || minutes <= 0) {
    log(`DEPLOY_TIMEOUT_MINUTES must be a positive number of minutes, got "${env.DEPLOY_TIMEOUT_MINUTES}"`);
    return 1;
  }
  const timeoutMs = minutes * 60_000;
  // Snapshot first: an older "done" deployment must not be mistaken for ours.
  const knownIds = new Set((await client.listDeployments(id)).map((d) => d.deploymentId));
  const title = `dokstage ${(env.GITHUB_SHA || '').slice(0, 7)} run ${env.GITHUB_RUN_ID || 'local'}`.trim();
  await client.deploy(id, { title, description: env.GITHUB_REPOSITORY || '' });
  log('Deployment triggered; waiting for Dokploy to finish...');
  const r = await waitForDeploy(client, id, { knownIds, timeoutMs, intervalMs, sleep, title });
  log(`Deployment ${r.deploymentId} finished with status: ${r.status}`);
  return r.status === 'done' ? 0 : 1;
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const client = createClient({ baseUrl: process.env.DOKPLOY_URL, apiKey: process.env.DOKPLOY_API_KEY });
    process.exit(await runWaitDeploy(process.env, client));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
