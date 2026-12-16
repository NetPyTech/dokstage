import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readDokployEnv } from '../src/lib/env.js';
import dokploy from '../src/commands/dokploy.js';

const apps = [
  { project: 'testing', app: 'my-web', applicationId: 'abc123' },
  { project: 'other', app: 'api', applicationId: 'zzz' },
];
const fakeClient = {
  listApps: async () => apps,
  findApps: async (t) => apps.filter((a) => `${a.project}/${a.app}`.includes(t)),
  getApplicationId: async (p, a) => apps.find((x) => x.project === p && x.app === a)?.applicationId ?? null,
};
const run = async (positional, env = { DOKPLOY_URL: 'https://d', DOKPLOY_API_KEY: 'k' }) => {
  const o = { out: '', err: '' };
  const code = await dokploy({
    positional, flags: {}, env,
    io: { out: (s) => (o.out += s), err: (s) => (o.err += s) },
    deps: { createClient: () => fakeClient },
  });
  return { code, ...o };
};

test('readDokployEnv names every missing variable', () => {
  assert.throws(() => readDokployEnv({}), (e) => /DOKPLOY_URL/.test(e.message) && /DOKPLOY_API_KEY/.test(e.message));
});

test('readDokployEnv returns baseUrl and apiKey', () => {
  assert.deepEqual(readDokployEnv({ DOKPLOY_URL: 'https://d/', DOKPLOY_API_KEY: 'k' }), { baseUrl: 'https://d/', apiKey: 'k' });
});

test('apps prints project/app<TAB>id per line', async () => {
  const r = await run(['apps']);
  assert.equal(r.code, 0);
  assert.equal(r.out, 'testing/my-web\tabc123\nother/api\tzzz\n');
});

test('find filters by text', async () => {
  assert.equal((await run(['find', 'web'])).out, 'testing/my-web\tabc123\n');
});

test('id prints only the application id', async () => {
  assert.equal((await run(['id', 'testing', 'my-web'])).out, 'abc123\n');
});

test('id exits 1 with a message on stderr when not found', async () => {
  const r = await run(['id', 'testing', 'missing']);
  assert.equal(r.code, 1);
  assert.match(r.err, /not found/i);
});

test('missing env exits 1 naming the variables', async () => {
  const r = await run(['apps'], {});
  assert.equal(r.code, 1);
  assert.match(r.err, /DOKPLOY_URL/);
});

test('dokploy with no subcommand shows usage listing apps, find and id, without needing credentials', async () => {
  const r = await run([], {});
  assert.equal(r.code, 2);
  for (const w of ['apps', 'find', 'id']) assert.match(r.err, new RegExp(w));
  assert.doesNotMatch(r.err, /Missing environment/);
});

test('dokploy id with the wrong number of arguments shows usage', async () => {
  const r = await run(['id', 'only-one']);
  assert.equal(r.code, 2);
  assert.match(r.err, /usage/i);
});

test('missing credentials tell the user exactly how to set them', async () => {
  const r = await run(['apps'], {});
  assert.equal(r.code, 1);
  assert.match(r.err, /export DOKPLOY_URL=/);
  assert.match(r.err, /export DOKPLOY_API_KEY=/);
});

test('an invalid DOKPLOY_URL is named without the "set them first" hint (both variables are set)', async () => {
  const o = { err: '' };
  const code = await dokploy({ positional: ['apps'], flags: {}, env: { DOKPLOY_URL: 'not a url', DOKPLOY_API_KEY: 'k' }, io: { out: () => {}, err: (s) => (o.err += s) }, deps: {} });
  assert.equal(code, 1);
  assert.match(o.err, /DOKPLOY_URL must be a full URL/);
  assert.doesNotMatch(o.err, /Set them first|export DOKPLOY_/);
});

test('apps shows the environment as a third column and id accepts an optional environment', async () => {
  const client = {
    listApps: async () => [{ project: 'p', app: 'web', environment: 'staging', applicationId: 'S1' }],
    findApps: async () => [],
    getApplicationId: async (p, a, e) => {
      if (e === 'staging') return 'S1';
      throw new Error('Application "web" exists in more than one environment (production, staging); pass the environment');
    },
  };
  const run2 = async (positional) => {
    const o = { out: '', err: '' };
    const code = await dokploy({ positional, flags: {}, env: { DOKPLOY_URL: 'https://d', DOKPLOY_API_KEY: 'k' }, io: { out: (s) => (o.out += s), err: (s) => (o.err += s) }, deps: { createClient: () => client } });
    return { code, ...o };
  };
  assert.equal((await run2(['apps'])).out, 'p/web\tS1\tstaging\n');
  assert.equal((await run2(['id', 'p', 'web', 'staging'])).out, 'S1\n');
  const amb = await run2(['id', 'p', 'web']);
  assert.equal(amb.code, 1);
  assert.match(amb.err, /more than one environment/);
});
