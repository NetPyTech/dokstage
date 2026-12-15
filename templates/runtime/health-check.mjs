#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { isHttpUrl } from './config-check.mjs';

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

export async function runHealth(env, { log = console.log, ...opts } = {}) {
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runHealth(process.env));
}
