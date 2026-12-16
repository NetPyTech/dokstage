import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, waitForDeploy, DokployError } from '../templates/runtime/dokploy.mjs';

const res = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
});

const projects = [
  { name: 'Testing', environments: [{ applications: [{ name: 'My-Web', applicationId: 'abc123' }] }] },
  { name: 'Other', environments: [{ applications: [{ name: 'api', applicationId: 'zzz' }, { name: 'web', applicationId: 'www' }] }] },
];

const clientWith = (handler) => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { calls, client: createClient({ baseUrl: 'https://dok.example/', apiKey: 'KEY', fetchImpl }) };
};

test('listApps flattens projects > environments > applications', async () => {
  const { client, calls } = clientWith(() => res(200, projects));
  assert.deepEqual(await client.listApps(), [
    { project: 'Testing', app: 'My-Web', environment: undefined, applicationId: 'abc123' },
    { project: 'Other', app: 'api', environment: undefined, applicationId: 'zzz' },
    { project: 'Other', app: 'web', environment: undefined, applicationId: 'www' },
  ]);
  assert.equal(calls[0].url, 'https://dok.example/api/project.all');
});

test('getApplicationId is case-insensitive and returns null when absent', async () => {
  const { client } = clientWith(() => res(200, projects));
  assert.equal(await client.getApplicationId('testing', 'my-web'), 'abc123');
  assert.equal(await client.getApplicationId('testing', 'nope'), null);
});

test('findApps filters by substring on project/app', async () => {
  const { client } = clientWith(() => res(200, projects));
  assert.deepEqual((await client.findApps('WEB')).map((a) => a.applicationId), ['abc123', 'www']);
});

test('deploy sends x-api-key and tolerates an empty body', async () => {
  const { client, calls } = clientWith(() => res(200));
  await client.deploy('abc123', { title: 't' });
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['x-api-key'], 'KEY');
  assert.equal(JSON.parse(calls[0].init.body).applicationId, 'abc123');
});

test('deploy throws DokployError carrying status on 401', async () => {
  const { client } = clientWith(() => res(401, 'nope'));
  await assert.rejects(client.deploy('abc123'), (e) => e instanceof DokployError && e.status === 401);
});

test('listDeployments maps to deploymentId/status/createdAt', async () => {
  const { client, calls } = clientWith(() => res(200, [{ deploymentId: 'd1', status: 'done', createdAt: 'x', extra: 1 }]));
  assert.deepEqual(await client.listDeployments('abc 1'), [{ deploymentId: 'd1', status: 'done', createdAt: 'x' }]);
  assert.match(calls[0].url, /deployment\.all\?applicationId=abc%201$/);
});

const seq = (...lists) => {
  let i = 0;
  return { listDeployments: async () => lists[Math.min(i++, lists.length - 1)] };
};
const opts = (knownIds) => ({ knownIds: new Set(knownIds), timeoutMs: 100, intervalMs: 10, sleep: async () => {} });

test('waitForDeploy ignores a done deployment whose id was known before the trigger', async () => {
  const old = { deploymentId: 'old', status: 'done' };
  const client = seq([old], [old, { deploymentId: 'new', status: 'running' }], [old, { deploymentId: 'new', status: 'done' }]);
  assert.deepEqual(await waitForDeploy(client, 'a1', opts(['old'])), { status: 'done', deploymentId: 'new' });
});

test('waitForDeploy returns error status for a failed deployment', async () => {
  const client = seq([{ deploymentId: 'n', status: 'error' }]);
  assert.deepEqual(await waitForDeploy(client, 'a1', opts([])), { status: 'error', deploymentId: 'n' });
});

test('waitForDeploy rejects with a timeout naming the application when only known ids appear', async () => {
  const client = seq([{ deploymentId: 'old', status: 'done' }]);
  await assert.rejects(waitForDeploy(client, 'app-77', opts(['old'])), /app-77/);
});

test('createClient fails with a clear message when DOKPLOY_URL or the API key is missing/invalid', () => {
  assert.throws(() => createClient({ baseUrl: undefined, apiKey: 'k' }), /DOKPLOY_URL/);
  assert.throws(() => createClient({ baseUrl: 'dokploy.example.com', apiKey: 'k' }), /DOKPLOY_URL.*http/i);
  assert.throws(() => createClient({ baseUrl: 'https://d', apiKey: '' }), /DOKPLOY_API_KEY/);
});

test('a non-list response (wrong URL, HTML page) is reported as such, not as a TypeError', async () => {
  const { client } = clientWith(() => res(200, '<html>login</html>'));
  await assert.rejects(client.listApps(), (e) => e.name === 'DokployError' && /unexpected response/i.test(e.message) && /DOKPLOY_URL/.test(e.message));
  await assert.rejects(client.listDeployments('a'), /unexpected response/i);
});

test('waitForDeploy survives transient poll errors but gives up after repeated ones', async () => {
  let n = 0;
  const flaky = { listDeployments: async () => { n++; if (n <= 2) throw new Error('boom'); return [{ deploymentId: 'new', status: 'done' }]; } };
  assert.deepEqual(await waitForDeploy(flaky, 'a1', opts([])), { status: 'done', deploymentId: 'new' });
  const dead = { listDeployments: async () => { throw new Error('network down'); } };
  await assert.rejects(waitForDeploy(dead, 'a1', { ...opts([]), timeoutMs: 1000, intervalMs: 10 }), /network down/);
});

const twoEnvs = [{ name: 'P', environments: [
  { name: 'production', applications: [{ name: 'web', applicationId: 'PROD-ID' }] },
  { name: 'staging', applications: [{ name: 'web', applicationId: 'STAGE-ID' }, { name: 'api', applicationId: 'API-ID' }] },
] }];

test('listApps keeps the environment, and an app name in two environments is ambiguous, never silently the first', async () => {
  const { client } = clientWith(() => res(200, twoEnvs));
  assert.deepEqual((await client.listApps()).map((a) => a.environment), ['production', 'staging', 'staging']);
  await assert.rejects(client.getApplicationId('P', 'web'), (e) => e.name === 'DokployError' && /more than one/i.test(e.message) && /production/.test(e.message) && /staging/.test(e.message));
  assert.equal(await client.getApplicationId('P', 'web', 'staging'), 'STAGE-ID');
  assert.equal(await client.getApplicationId('P', 'api'), 'API-ID');
  assert.equal(await client.getApplicationId('P', 'web', 'nope'), null);
});

test('waitForDeploy ignores a deployment by someone else when the API reports titles and ours is identifiable', async () => {
  const mine = 'dokstage abc1234 run 99';
  const client = seq(
    [{ deploymentId: 'manual', status: 'done', title: 'Manual deployment' }, { deploymentId: 'ours', status: 'running', title: mine }],
    [{ deploymentId: 'manual', status: 'done', title: 'Manual deployment' }, { deploymentId: 'ours', status: 'error', title: mine }],
  );
  assert.deepEqual(await waitForDeploy(client, 'a1', { ...opts([]), title: mine }), { status: 'error', deploymentId: 'ours' });
  // if the API gives no titles at all, fall back to "any new deployment"
  assert.deepEqual(await waitForDeploy(seq([{ deploymentId: 'n', status: 'done' }]), 'a1', { ...opts([]), title: mine }), { status: 'done', deploymentId: 'n' });
});

test('the deploy title carries the run id so a deployment can be traced to its CI run', async () => {
  const { runWaitDeploy } = await import('../templates/runtime/wait-deploy.mjs');
  let sent;
  const client = { listDeployments: async () => (sent ? [{ deploymentId: 'n', status: 'done', title: sent }] : []), deploy: async (_id, { title }) => { sent = title; } };
  await runWaitDeploy({ DOKPLOY_APPLICATION_ID: 'a', GITHUB_SHA: 'abcdef123456', GITHUB_RUN_ID: '4242' }, client, { log: () => {}, sleep: async () => {} });
  assert.match(sent, /abcdef1/);
  assert.match(sent, /4242/);
});

test('error messages never contain the API key, and a huge upstream body is truncated', async () => {
  const KEY = 'super-secret-api-key-123';
  const echoing = createClient({ baseUrl: 'https://d', apiKey: KEY, fetchImpl: async () => ({ ok: false, status: 401, text: async () => `denied for x-api-key: ${KEY} ${'z'.repeat(5000)}` }) });
  await assert.rejects(echoing.listApps(), (e) => !e.message.includes(KEY) && e.message.includes('***') && e.message.length < 800);
});

test('waitForDeploy honours the wall-clock timeout even when every poll is slow (not just a count of polls)', async () => {
  let t = 0;
  const now = () => t;
  const slow = { listDeployments: async () => { t += 40_000; return [{ deploymentId: 'old', status: 'done' }]; } };
  const slept = [];
  const sleep = async (ms) => { slept.push(ms); t += ms; };
  await assert.rejects(waitForDeploy(slow, 'a1', { knownIds: new Set(['old']), timeoutMs: 100_000, intervalMs: 5_000, sleep, now }), /Timed out/);
  assert.ok(t <= 100_000 + 40_000 + 5_000, `ran for ${t}ms against a 100000ms limit`);
});

test('MAX_POLL_FAILURES really aborts: exactly 5 consecutive failures, not a long timeout', async () => {
  let calls = 0;
  const dead = { listDeployments: async () => { calls++; throw new Error('network down'); } };
  await assert.rejects(waitForDeploy(dead, 'a1', { ...opts([]), timeoutMs: 100_000, intervalMs: 10 }), (e) => /network down/.test(e.message) && !/Timed out/.test(e.message));
  assert.equal(calls, 5);
});

test('REGRESSION (found in real CI): when Dokploy does NOT echo our title, a new finished deployment still counts', async () => {
  // real Dokploy returned titles that differ from the one we sent; filtering on it timed out a successful deploy
  const client = seq([{ deploymentId: 'new', status: 'done', title: 'Manual deployment' }]);
  assert.deepEqual(await waitForDeploy(client, 'a1', { ...opts([]), title: 'dokstage abc1234 run 99' }), { status: 'done', deploymentId: 'new' });
});

test('a timeout says which new deployments it saw, so a mismatch is diagnosable', async () => {
  const client = seq([{ deploymentId: 'abcdef123456', status: 'running', title: 'Manual deployment' }]);
  await assert.rejects(waitForDeploy(client, 'app-1', { ...opts([]), title: 'x' }), (e) => /Timed out/.test(e.message) && /running/.test(e.message) && /Manual deployment/.test(e.message));
});

test('createClient never puts the (secret) Dokploy URL in an error message, and tolerates stray whitespace', async () => {
  assert.throws(() => createClient({ baseUrl: 'admin:hunter2@dokploy.internal', apiKey: 'k' }), (e) => !e.message.includes('hunter2') && /DOKPLOY_URL/.test(e.message));
  let url;
  const c = createClient({ baseUrl: '  https://d.example/\n', apiKey: 'k', fetchImpl: async (u) => { url = u; return { ok: true, status: 200, text: async () => '[]' }; } });
  await c.listApps();
  assert.equal(url, 'https://d.example/api/project.all');
});

test('an older Dokploy (applications directly on the project, no environments) is still listed', async () => {
  const old = [{ name: 'P', applications: [{ name: 'web', applicationId: 'OLD-ID' }] }];
  const { client } = clientWith(() => res(200, old));
  assert.deepEqual(await client.listApps(), [{ project: 'P', app: 'web', environment: undefined, applicationId: 'OLD-ID' }]);
  assert.equal(await client.getApplicationId('P', 'web'), 'OLD-ID');
});

test('an error page that names the (secret) Dokploy host, like a Cloudflare 522, is quoted without the host', async () => {
  const page = '<html><title>dok-secret.example | 522: Connection timed out</title></html>';
  const c = createClient({ baseUrl: 'https://dok-secret.example', apiKey: 'KEY', fetchImpl: async () => res(522, page) });
  await assert.rejects(c.listApps(), (e) => !e.message.includes('dok-secret') && /522.*\*\*\* \| 522: Connection timed out/.test(e.message));
});
