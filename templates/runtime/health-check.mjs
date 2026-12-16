#!/usr/bin/env node
import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isHttpUrl, parseApps, readResults, writeResults } from './apps.mjs';
import { stateDir } from './state-dir.mjs';

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function checkHealth({ url, fetchImpl = fetch, attempts = 30, intervalMs = 2000, requestTimeoutMs = 10_000, sleep = defaultSleep, report = () => {} }) {
  let last = 'no response';
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(requestTimeoutMs) });
      if (res.ok) return true;
      last = `HTTP ${res.status}`;
      await res.body?.cancel?.(); // release the connection
    } catch (e) {
      last = `${e.message}${e.cause?.code ? ` (${e.cause.code})` : ''}`;
    }
    if (i < attempts - 1) await sleep(intervalMs);
  }
  report(last);
  return false;
}

// Every app is already deployed by now, so check them all instead of stopping at the first bad one.
export async function runHealth(env, { log = console.log, ...opts } = {}) {
  const apps = parseApps(env);
  if (!apps) return checkOne(env, { log, ...opts });
  const results = readResults(stateDir(env));
  let code = 0;
  for (const { name, health } of apps) {
    if (!health) {
      log(`${name}: no health URL, not checked`);
      continue;
    }
    const failed = await checkOne({ HEALTH_URL: health }, { log, ...opts });
    const row = results.find((r) => r.name === name);
    if (row) row.health = failed ? 'unhealthy' : 'healthy';
    writeResults(stateDir(env), results); // now, so a job cancelled during a later app still reports this one
    code ||= failed;
  }
  return code;
}

async function checkOne(env, { log, ...opts }) {
  if (!env.HEALTH_URL) {
    log('Missing HEALTH_URL (set the repository variable HEALTH_URL to your staging health endpoint)');
    return 1;
  }
  if (!isHttpUrl(env.HEALTH_URL)) {
    log(`HEALTH_URL is not a valid http(s) URL: "${env.HEALTH_URL}"`);
    return 1;
  }
  let detail = '';
  const ok = await checkHealth({ url: env.HEALTH_URL, ...opts, report: (d) => (detail = d) });
  log(ok ? `✅ ${env.HEALTH_URL} is healthy` : `❌ ${env.HEALTH_URL} did not become healthy in time (last result: ${detail})`);
  return ok ? 0 : 1;
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exit(await runHealth(process.env));
}
