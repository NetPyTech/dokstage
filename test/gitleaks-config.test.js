import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGitleaksConfig, RULE_ID } from '../templates/runtime/gitleaks-config.mjs';

test('with no repo config, the default rules stay on and the dokstage rule is added', () => {
  const out = buildGitleaksConfig(null);
  assert.match(out, /\[extend\]\s*\nuseDefault = true/);
  assert.ok(out.includes(`id = "${RULE_ID}"`));
});

test("a repo's own .gitleaks.toml is kept verbatim and the rule is appended once (idempotent)", () => {
  const repo = '[extend]\nuseDefault = true\n\n[allowlist]\npaths = [\'\'\'ignored\\.py\'\'\']\n';
  const once = buildGitleaksConfig(repo);
  assert.ok(once.startsWith(repo));
  assert.equal(once.split(`id = "${RULE_ID}"`).length - 1, 1);
  assert.equal(buildGitleaksConfig(once), once);
});

const works = (b) => !!b && spawnSync(b, ['version']).status === 0;
const bin = [process.env.GITLEAKS_BIN, 'gitleaks'].find(works);
const live = { skip: bin ? false : `no working gitleaks binary (GITLEAKS_BIN=${process.env.GITLEAKS_BIN ?? 'unset'}); set it or install gitleaks to run the real-scanner checks` };

function scan(files, repoConfig = null) {
  const dir = mkdtempSync(join(tmpdir(), 'gl-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  const cfg = join(dir, '.dokstage-gitleaks.toml');
  writeFileSync(cfg, buildGitleaksConfig(repoConfig));
  const r = spawnSync(bin, ['dir', dir, '--config', cfg, '--no-banner', '--redact', '-v'], { encoding: 'utf8' });
  const found = [...(r.stdout + r.stderr).matchAll(/File:\s+\S*\/([^/\s]+)\s/g)].map((m) => m[1]);
  const rules = [...(r.stdout + r.stderr).matchAll(/RuleID:\s+(\S+)/g)].map((m) => m[1]);
  return { code: r.status, found: new Set(found), rules };
}

const LETTERS = 'RFUhpzbfiWaPINbWqYEpZNCfXYPljuHsNzTyQHPzjkSdgbhpwumOuNVZgthhyQwv'; // random all-letter fake: the shape the default Gitleaks rule misses
const WITH_STOPWORD = '7glkc7Wk39TNrruoFeSzqKDMuAhpn7Vic0HjSNFNlR9nque9v3kuHIGHa70pKYyN'; // contains "HIGH"

test('catches an all-letter key (default Gitleaks misses this)', live, () => {
  const r = scan({ 'a.py': `API_KEY = "${LETTERS}"\n` });
  assert.ok(r.found.has('a.py'), [...r.found].join());
});

test('catches a key containing a stopword such as HIGH', live, () => {
  assert.ok(scan({ 'b.py': `API_KEY = "${WITH_STOPWORD}"\n` }).found.has('b.py'));
});

test('catches unquoted env style and JSON header style', live, () => {
  const r = scan({ 'c.env': `SERVICE_API_TOKEN=${LETTERS}\n`, 'd.json': `{"x-api-key": "${LETTERS}"}\n` });
  assert.ok(r.found.has('c.env') && r.found.has('d.json'), [...r.found].join());
});

test('does not flag ordinary long strings, short values, or non-credential names', live, () => {
  const r = scan({
    'e.js': 'const description = "AVeryLongCamelCaseIdentifierThatIsDefinitelyNotASecretValueAtAll"\n',
    'f.js': 'const authProvider = "SomeVeryLongHumanReadableDescriptiveNameForTheAuthProvider"\n',
    'g.js': 'const apiKey = "short-value"\n',
    'h.js': 'const token = process.env.SERVICE_TOKEN_VALUE_FROM_THE_ENVIRONMENT_SETTINGS\n',
  });
  assert.deepEqual([...r.found], []);
});

test("still honours the repo's own allowlist", live, () => {
  const r = scan({ 'ignored.py': `API_KEY = "${LETTERS}"\n` }, "[extend]\nuseDefault = true\n\n[allowlist]\npaths = ['''ignored\\.py''']\n");
  assert.equal(r.found.has('ignored.py'), false);
});

test('detects at least 98% of 300 random 64-character all-letter keys (the shape the default rule misses)', live, async () => {
  const { randomInt } = await import('node:crypto');
  const abc = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const files = {};
  for (let i = 0; i < 300; i++) files[`k${i}.py`] = `API_KEY = "${Array.from({ length: 64 }, () => abc[randomInt(abc.length)]).join('')}"\n`;
  const r = scan(files);
  assert.ok(r.found.size >= 294, `only ${r.found.size}/300 detected`);
});

test('a repo config with no [extend] keeps the default rules (an allowlist-only file must not switch them off)', () => {
  const out = buildGitleaksConfig("title = \"mine\"\n\n[allowlist]\npaths = ['''x''']\n");
  assert.ok(out.startsWith('title = "mine"'));
  assert.match(out, /\[extend\]\s*\nuseDefault = true/);
  assert.equal((out.match(/^\s*\[extend\]/gm) || []).length, 1);
});

test('an explicit [extend] in the repo config is respected as-is', () => {
  const out = buildGitleaksConfig('[extend]\npath = "base.toml"\n');
  assert.equal((out.match(/^\s*\[extend\]/gm) || []).length, 1);
  assert.doesNotMatch(out, /useDefault/);
});

test('the rule id is detected as an actual rule id, not inside a comment, and in either quote style', () => {
  const inComment = buildGitleaksConfig(`# id = "${RULE_ID}"\n[extend]\nuseDefault = true\n`);
  assert.equal(inComment.split(`id = "${RULE_ID}"`).length - 1, 2, 'a comment mention must not suppress the rule');
  const single = `[extend]\nuseDefault = true\n[[rules]]\nid = '${RULE_ID}'\nregex = '''x'''\n`;
  assert.equal(buildGitleaksConfig(single), single);
});

test('catches compound key names, Bearer tokens, := and bracket assignments', live, () => {
  const r = scan({
    'a.env': `ENCRYPTION_KEY=${LETTERS}\n`,
    'b.http': `Authorization: Bearer ${LETTERS}\n`,
    'c.go': `token := "${LETTERS}"\n`,
    'd.py': `headers['x-api-key'] = "${LETTERS}"\n`,
    'e.js': `const PRIVATE_KEY = "${LETTERS}";\n`,
  });
  for (const f of ['a.env', 'b.http', 'c.go', 'd.py', 'e.js']) assert.ok(r.found.has(f), `${f} not flagged; got ${[...r.found].join()}`);
});

test('the dokstage rule does not fire on certificates, hashes, paths or URLs assigned to credential-like names, nor on long low-entropy text', live, () => {
  const b64 = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gunVTLw7onLRnrq0';
  const r = scan({
    'a.js': `const authCert = "${b64}";\n`,
    'b.js': `const passwordHash = "${b64}";\n`,
    'c.js': 'const authRedirectPath = "/oauth/authorize/callback/with/a/very/long/path/that/keeps/going/and/going/on";\n',
    'd.js': `const tokenUrl = "https://example.com/${'a'.repeat(70)}";\n`,
    'e.js': `const authMessage = "${'passwordpassword'.repeat(6)}";\n`,
  });
  // (Gitleaks' own default generic rule may still flag some of these; this checks the dokstage rule only)
  assert.equal(r.rules.includes(RULE_ID), false, r.rules.join());
});
