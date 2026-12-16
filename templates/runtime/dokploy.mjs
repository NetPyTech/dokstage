// Dokploy API client. Single source: the CLI imports it and `init` vendors it into .dokstage/.
export class DokployError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'DokployError';
    this.status = status;
  }
}

const TERMINAL = new Set(['done', 'error', 'cancelled']);
const MAX_POLL_FAILURES = 5;
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createClient({ baseUrl, apiKey, fetchImpl = fetch, requestTimeoutMs = 15_000 }) {
  baseUrl = typeof baseUrl === 'string' ? baseUrl.trim() : baseUrl;
  if (typeof baseUrl !== 'string' || !/^https?:\/\/\S+$/i.test(baseUrl)) {
    // the URL is a secret and this message can end up in the emailed log, so it is not shown
    throw new DokployError('DOKPLOY_URL must be a full URL starting with http:// or https:// (the value is not shown because it is a secret)');
  }
  if (!apiKey) throw new DokployError('DOKPLOY_API_KEY is empty');
  const root = baseUrl.replace(/\/+$/, '');
  // Upstream bodies can echo request headers (the API key), and error pages name the host (Cloudflare's 52x <title>),
  // which is part of the secret DOKPLOY_URL; never put either, or a huge body, in an error.
  let hostname = '';
  try {
    hostname = new URL(root).hostname;
  } catch {
    // checked above to look like a URL; an unparseable one has no host to hide
  }
  const hide = [apiKey, ...(hostname.length >= 4 ? [hostname] : [])];
  const safe = (text) => hide.reduce((t, s) => t.split(s).join('***'), String(text)).slice(0, 500);

  async function request(method, path, body) {
    const signal = AbortSignal.timeout(requestTimeoutMs);
    let res;
    let text;
    try {
      res = await fetchImpl(`${root}${path}`, {
        method,
        headers: { accept: 'application/json', 'content-type': 'application/json', 'x-api-key': apiKey },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
        redirect: 'manual', // a redirect would replay x-api-key to another host and turn a POST into a GET
      });
      text = await res.text();
    } catch (e) {
      if (signal.aborted) throw new DokployError(`Dokploy ${method} ${path} timed out after ${requestTimeoutMs}ms`);
      // undici reports every network failure as "fetch failed"; the real reason (ENOTFOUND, ECONNREFUSED...) is in the cause
      const why = e?.cause?.code;
      if (why && !String(e.message).includes(why)) e.message = `${e.message} (${why})`;
      throw e;
    }
    if (res.status >= 300 && res.status < 400) {
      // only the scheme: the full address would print the secret Dokploy host into logs and emails
      const location = res.headers?.get?.('location');
      let to = 'another address';
      try {
        if (location) to = `an ${new URL(location, root).protocol}// address`;
      } catch {
        // unreadable Location header: keep the generic wording
      }
      throw new DokployError(`Dokploy ${method} ${path} redirects to ${to}. Set DOKPLOY_URL to the address it redirects to (use https://).`, res.status);
    }
    if (!res.ok) throw new DokployError(`Dokploy ${method} ${path} failed: HTTP ${res.status} ${safe(text)}`.trim(), res.status);
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  const asList = (data, path) => {
    if (Array.isArray(data)) return data;
    throw new DokployError(`Unexpected response from Dokploy ${path} (expected a list, got ${data === null ? 'an empty body' : typeof data === 'string' ? `text: "${safe(data).slice(0, 40).replace(/\s+/g, ' ')}"` : typeof data}). Check that DOKPLOY_URL points at your Dokploy instance.`);
  };

  async function listApps() {
    const projects = asList(await request('GET', '/api/project.all'), '/api/project.all');
    return projects.flatMap((p) =>
      (p.environments ?? [{ name: undefined, applications: p.applications }]).flatMap((e) =>
        (e.applications ?? []).map((a) => ({ project: p.name, app: a.name, environment: e.name, applicationId: a.applicationId })),
      ),
    );
  }

  return {
    listApps,
    async findApps(text) {
      const needle = text.toLowerCase();
      return (await listApps()).filter((a) => `${a.project}/${a.app}`.toLowerCase().includes(needle));
    },
    // An app name can exist in several environments of one project (production/staging): never guess.
    async getApplicationId(project, app, environment) {
      const same = (await listApps()).filter((a) => a.project.toLowerCase() === project.toLowerCase() && a.app.toLowerCase() === app.toLowerCase());
      const matches = environment ? same.filter((a) => String(a.environment ?? '').toLowerCase() === environment.toLowerCase()) : same;
      if (!environment && matches.length > 1) {
        throw new DokployError(`Application "${app}" in project "${project}" exists in more than one environment (${matches.map((m) => m.environment).join(', ')}); pass the environment`);
      }
      return matches[0] ? matches[0].applicationId : null;
    },
    async deploy(applicationId, { title = 'Manual deployment', description = 'Triggered via dokstage' } = {}) {
      await request('POST', '/api/application.deploy', { applicationId, title, description });
    },
    async listDeployments(applicationId) {
      const path = `/api/deployment.all?applicationId=${encodeURIComponent(applicationId)}`;
      const list = asList(await request('GET', path), '/api/deployment.all');
      return list.map(({ deploymentId, status, createdAt, title }) => ({ deploymentId, status, createdAt, ...(title !== undefined ? { title } : {}) }));
    },
  };
}

// Waits for a deployment whose id is NOT in knownIds (so an older `done` is never mistaken for ours).
// The limit is wall-clock time, so slow polls cannot stretch the wait past timeoutMs.
export async function waitForDeploy(client, applicationId, { knownIds = new Set(), timeoutMs, intervalMs, sleep = defaultSleep, now = Date.now, title }) {
  const deadline = now() + timeoutMs;
  let failures = 0;
  let lastError;
  let lastSeen = [];
  for (;;) {
    let list;
    try {
      list = await client.listDeployments(applicationId);
      failures = 0;
    } catch (e) {
      // one slow or dropped poll must not fail a deployment that is still progressing
      lastError = e;
      if (++failures >= MAX_POLL_FAILURES) throw e;
    }
    if (list) {
      const fresh = list.filter((d) => !knownIds.has(d.deploymentId));
      // If Dokploy echoes our title on some new deployment, only that one counts (not a manual deployment finishing
      // meanwhile). If it does not (older versions, or it stores another title), any new deployment counts.
      const ours = title ? fresh.filter((d) => d.title === title) : [];
      const mine = ours.length ? ours : fresh;
      lastSeen = fresh;
      const finished = mine.find((d) => TERMINAL.has(d.status));
      if (finished) return { status: finished.status, deploymentId: finished.deploymentId };
    }
    if (now() >= deadline) break;
    await sleep(Math.min(intervalMs, Math.max(0, deadline - now())));
  }
  const seen = lastSeen.length ? ` Saw ${lastSeen.length} new deployment(s) that had not finished: ${lastSeen.slice(0, 5).map((d) => `${String(d.deploymentId).slice(0, 8)} ${d.status}${d.title ? ` "${d.title}"` : ''}`).join(', ')}.` : ' No new deployment appeared.';
  throw new Error(`Timed out waiting for a new deployment of application ${applicationId}.${seen}${lastError ? ` (last poll error: ${lastError.message})` : ''}`);
}
