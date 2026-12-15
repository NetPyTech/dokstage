#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { createClient, waitForDeploy } from './dokploy.mjs';

export async function runWaitDeploy(env, client, { log = console.log, sleep, intervalMs = 5000 } = {}) {
  const id = env.DOKPLOY_APPLICATION_ID;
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const client = createClient({ baseUrl: process.env.DOKPLOY_URL, apiKey: process.env.DOKPLOY_API_KEY });
    process.exit(await runWaitDeploy(process.env, client));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
