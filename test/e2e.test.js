import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { makeRepo } from './helpers.js';
import { main } from '../src/cli.js';

const FAKE = {
  DOKPLOY_URL: 'https://fake-dokploy.example.test',
  DOKPLOY_API_KEY: 'FAKE-KEY-0123456789',
  DOKPLOY_PROJECT: 'fake-proj-zq9',
  DOKPLOY_APP: 'fake-app-zq9',
  HEALTH_URL: 'https://fake-staging.example.test/healthz',
  RESEND_API_KEY: 'FAKE-RESEND-KEY',
  RESEND_TO_EMAILS: 'ops@fake-mail.example.test',
  RESEND_FROM_EMAIL: 'ci@fake-mail.example.test',
};

const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});

test('init > add > steps > upgrade works end to end and hardcodes nothing', async () => {
  const cwd = makeRepo({ 'package.json': '{"scripts":{"test":"node --test"}}', 'alembic.ini': '' });
  process.chdir(cwd);
  Object.assign(process.env, FAKE);
  const o = { out: '', err: '' };
  const io = { out: (s) => (o.out += s), err: (s) => (o.err += s) };
  const deps = {
    gh: { assertReady: () => ({ repo: 'acme/web' }), setSecret() {}, deleteSecret() {}, setVariable() {}, deleteVariable() {} },
    createClient: () => ({ getApplicationId: async () => 'APP-1' }),
  };

  assert.equal(await main(['init', '--yes'], io, deps), 0, o.err);
  assert.equal(await main(['add', 'test'], io, deps), 0, o.err);
  assert.equal(await main(['add', 'migrate'], io, deps), 0, o.err);

  o.err = '';
  assert.equal(await main(['steps'], io, deps), 1);
  assert.match(o.err, /run is empty/);

  writeFileSync(join(cwd, '.dokstage/steps/test.yml'), 'name: Unit\nphase: test\nrun: |\n  npm test\n');
  writeFileSync(join(cwd, '.dokstage/steps/migrate.yml'), 'name: Migrate\nphase: pre-deploy\nrun: |\n  alembic upgrade head\n');
  o.out = '';
  assert.equal(await main(['steps'], io, deps), 0);
  assert.ok(o.out.indexOf('test.yml') < o.out.indexOf('migrate.yml'), o.out);

  assert.equal(await main(['upgrade'], io, deps), 0);
  assert.match(readFileSync(join(cwd, '.dokstage/steps/test.yml'), 'utf8'), /npm test/);

  const managed = [...walk(join(cwd, '.github')), ...walk(join(cwd, '.dokstage'))];
  assert.ok(managed.length >= 10);
  for (const f of managed) {
    const t = readFileSync(f, 'utf8');
    for (const v of Object.values(FAKE)) assert.equal(t.includes(v), false, `${f} contains ${v}`);
  }
});

test('SETUP.md documents every secret and variable (runner install steps live in RUNNER.md)', () => {
  const doc = readFileSync(new URL('../Docs/SETUP.md', import.meta.url), 'utf8');
  for (const n of ['DOKPLOY_URL', 'DOKPLOY_API_KEY', 'DOKPLOY_APPLICATION_ID', 'MAIL_PROVIDER', 'MAIL_FROM', 'MAIL_TO', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'RESEND_API_KEY', 'RESEND_TO_EMAILS', 'RESEND_FROM_EMAIL',
    'STAGING_BRANCH', 'STAGING_RUNNER', 'HEALTH_URL', 'SCAN_MODE', 'DEPLOY_TIMEOUT_MINUTES', 'dokstage add']) {
    assert.ok(doc.includes(n), n);
  }
});

test('README lists the commands and links to SETUP.md', () => {
  const doc = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  for (const n of ['init', 'add', 'steps', 'doctor', 'upgrade', 'dokploy apps', 'Docs/SETUP.md']) assert.ok(doc.includes(n), n);
});

test('npm pack ships bin, src, templates and SETUP.md but not tests', () => {
  const r = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', shell: process.platform === 'win32' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const paths = (Array.isArray(out) ? out[0] : Object.values(out)[0]).files.map((f) => f.path);
  for (const p of ['bin/dokstage.js', 'src/cli.js', 'templates/workflow/dokstage-staging.yml', 'templates/runtime/dokploy.mjs', 'Docs/SETUP.md']) assert.ok(paths.includes(p), p);
  assert.equal(paths.some((p) => p.startsWith('test/')), false);
  assert.ok(existsSync(new URL('../templates/versions.json', import.meta.url)));
});
