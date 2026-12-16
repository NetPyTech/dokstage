import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

test('package.json is publishable and points at the NetPyTech/dokstage repo', () => {
  assert.equal(pkg.name, 'dokstage');
  assert.notEqual(pkg.private, true);
  assert.equal(pkg.repository?.url, 'git+https://github.com/NetPyTech/dokstage.git');
  assert.equal(pkg.bugs?.url, 'https://github.com/NetPyTech/dokstage/issues');
  assert.equal(pkg.homepage, 'https://github.com/NetPyTech/dokstage#readme');
  assert.ok(pkg.license && pkg.description && pkg.keywords?.length);
  assert.equal(pkg.engines.node, '>=18');
  assert.ok(pkg.files.includes('Docs/*.md'));
  assert.match(pkg.scripts.prepublishOnly, /npm test/);
});

const DOCS = ['README.md', 'RUNNER.md', 'SETUP.md', 'ARCHITECTURE.md', 'CODEBASE.md', 'PIPELINE.md', 'STEPS.md', 'DEVELOPMENT.md'];

test('Docs/ contains the full documentation set', () => {
  for (const f of DOCS) assert.ok(existsSync(join(root, 'Docs', f)), `Docs/${f}`);
});

test('every relative link in README.md and Docs/*.md resolves to a real file', () => {
  const files = ['README.md', ...readdirSync(join(root, 'Docs')).filter((f) => f.endsWith('.md')).map((f) => `Docs/${f}`)];
  const missing = [];
  for (const f of files) {
    const text = readFileSync(join(root, f), 'utf8');
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      const p = resolve(dirname(join(root, f)), target.split('#')[0]);
      if (!existsSync(p)) missing.push(`${f} -> ${target}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('README documents install via npm and the GitHub repo, and links every doc', () => {
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  assert.match(readme, /npm install -g dokstage/);
  assert.match(readme, /dokstage init/);
  assert.match(readme, /github\.com\/NetPyTech\/dokstage/);
  assert.doesNotMatch(readme, /npx github:<owner>/);
  for (const f of DOCS.filter((d) => d !== 'README.md')) assert.ok(readme.includes(`Docs/${f}`), f);
});

test("the repo's own workflows pin every action to a commit SHA and never use pull_request_target", () => {
  const dir = join(root, '.github/workflows');
  assert.ok(existsSync(join(dir, 'ci.yml')) && existsSync(join(dir, 'release.yml')));
  for (const f of readdirSync(dir)) {
    const text = readFileSync(join(dir, f), 'utf8');
    assert.doesNotMatch(text, /pull_request_target/);
    for (const [, u] of text.matchAll(/uses:\s*(\S+)/g)) assert.match(u, /@[0-9a-f]{40}$/, `${f}: ${u}`);
  }
});

test('no shipped file still points at the lowercase docs/ folder or an <owner> placeholder', () => {
  const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const bad = [...walk(join(root, 'src')), ...walk(join(root, 'templates')), join(root, 'README.md'), ...walk(join(root, 'Docs')).filter((f) => f.endsWith('.md'))]
    .filter((f) => /(^|[^A-Za-z])docs\/SETUP|npx github:<owner>/.test(readFileSync(f, 'utf8')));
  assert.deepEqual(bad, []);
});

test('docs state what the scanners really do, as verified against a live pipeline', () => {
  const read = (f) => readFileSync(join(root, f), 'utf8');
  const pipeline = read('Docs/PIPELINE.md');
  assert.doesNotMatch(pipeline, /Gitleaks catches secrets TruffleHog cannot verify \(for example a Dokploy API key\)/);
  assert.match(pipeline, /all-letter|only letters/i);
  assert.match(pipeline, /stopword/i);
  assert.match(pipeline, /ERROR severity/i);
  assert.match(pipeline, /\.gitleaks\.toml/);
  assert.match(pipeline, /commits\s*=/);
  assert.match(read('Docs/TROUBLESHOOTING.md'), /\.gitmodules/);
  assert.match(read('Docs/TROUBLESHOOTING.md'), /gitlink/i);
});

test('docs describe the new runtime files, the Gitleaks rule, the Semgrep report stage and the new checks', () => {
  const read = (f) => readFileSync(join(root, f), 'utf8');
  const code = read('Docs/CODEBASE.md');
  for (const n of ['gitleaks-config.mjs', 'state-dir.mjs', 'src/lib/git.js']) assert.ok(code.includes(n), n);
  const pipe = read('Docs/PIPELINE.md');
  for (const n of ['Semgrep report', 'dokstage-credential-assignment', 'redact', 'every problem']) assert.ok(pipe.toLowerCase().includes(n.toLowerCase()), n);
  const setup = read('Docs/SETUP.md');
  for (const n of ['repository root', 'org-level', '--on-runner']) assert.ok(setup.includes(n), n);
  assert.ok(read('Docs/ARCHITECTURE.md').toLowerCase().includes('redact'));
});

test("this repo's CI installs a checksum-verified Gitleaks so the live-rule tests actually run", () => {
  const ci = readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ci, /gitleaks/);
  assert.match(ci, /sha256sum -c/);
  assert.match(ci, /GITLEAKS_BIN/);
});

test('release.yml disables setup-node package caching (zizmor cache-poisoning in a publishing workflow)', () => {
  assert.match(readFileSync(join(root, '.github/workflows/release.yml'), 'utf8'), /package-manager-cache:\s*false/);
});

test('docs reflect the verified, hardened behaviour (no stale "not run end to end" claims)', () => {
  const read = (f) => readFileSync(join(root, f), 'utf8');
  const all = ['README.md', 'Docs/SETUP.md', 'Docs/ARCHITECTURE.md', 'Docs/PIPELINE.md'].map(read).join('\n');
  assert.doesNotMatch(all, /not (yet )?been (run|exercised)/i);
  assert.doesNotMatch(read('Docs/PIPELINE.md'), /Semgrep reports ERROR severity only/);
  const need = {
    'Docs/SETUP.md': ['DOKPLOY_ENVIRONMENT', 'tool failed', 'pnpm', 'Unknown flag'],
    'Docs/PIPELINE.md': ['echoes our title', '--findings-exit', 'exit-code 3', 'cancelled or timed out', 'nothing to scan', '--ok-exit', 'read-only', 'refs/heads', 'wall-clock', 'changes over time', 'typescript is not installed', 'Config check', '--hide'],
    'Docs/STEPS.md': ['unknown key', 'trailing comment', 'CRLF', 'tab'],
    'Docs/CODEBASE.md': ['config-check.mjs', 'exec.js'],
    'Docs/DEVELOPMENT.md': ['GITLEAKS_BIN'],
    'Docs/ARCHITECTURE.md': ['read-only', 'tool failed'],
  };
  for (const [f, words] of Object.entries(need)) {
    const text = read(f).toLowerCase();
    for (const w of words) assert.ok(text.includes(w.toLowerCase()), `${f}: ${w}`);
  }
});

test('open-source basics: MIT licence, NetPy as author, community files, issue forms', () => {
  const read = (f) => readFileSync(join(root, f), 'utf8');
  assert.equal(pkg.license, 'MIT');
  assert.match(pkg.author, /NetPy/);
  assert.match(pkg.author, /https:\/\/netpy\.in/);
  const lic = read('LICENSE');
  assert.match(lic, /MIT License/);
  assert.match(lic, /Copyright \(c\) 2026 NetPy/);
  assert.match(lic, /Permission is hereby granted, free of charge/);
  const sec = read('SECURITY.md');
  assert.match(sec, /private vulnerability reporting/i);
  assert.doesNotMatch(sec, /[\w.+-]+@[\w-]+\.[\w.]+/, 'no invented email address');
  const coc = read('CODE_OF_CONDUCT.md');
  assert.match(coc, /Contributor Covenant/);
  assert.match(coc, /version 2\.1/);
  const contrib = read('CONTRIBUTING.md');
  for (const w of ['npm test', 'GITLEAKS_BIN', 'Docs/DEVELOPMENT.md', 'secret']) assert.ok(contrib.includes(w), w);
  for (const f of ['.github/ISSUE_TEMPLATE/bug_report.yml', '.github/ISSUE_TEMPLATE/feature_request.yml', '.github/ISSUE_TEMPLATE/config.yml', '.github/pull_request_template.md']) {
    assert.ok(existsSync(join(root, f)), f);
  }
  assert.match(read('.github/ISSUE_TEMPLATE/config.yml'), /blank_issues_enabled:\s*false/);
  assert.match(read('.github/pull_request_template.md'), /\[ \] .*tests/i);
});

test('the published package includes the licence and README but none of the repo-only folders', async () => {
  const r = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  const paths = (Array.isArray(out) ? out[0] : Object.values(out)[0]).files.map((f) => f.path);
  for (const p of ['LICENSE', 'README.md', 'package.json', 'skills/dokstage/SKILL.md']) assert.ok(paths.includes(p), p); // the skill: npx dokstage skill copies it
  // npm matches `files` case-insensitively, so a stale lowercase docs/ folder on a developer machine would be
  // packed too. CI publishes from a clean checkout where it does not exist; scripts/check-pack.mjs blocks a local publish.
  const { findUnwanted } = await import('../scripts/check-pack.mjs');
  assert.deepEqual(findUnwanted(paths), existsSync(join(root, 'docs/SETUP.md')) ? ['docs/SETUP.md'] : []);
});

test('the pre-publish guard flags repo-only paths (docs/, test/, .github/, ...) that would end up in the tarball', async () => {
  const { findUnwanted } = await import('../scripts/check-pack.mjs');
  assert.deepEqual(findUnwanted(['bin/dokstage.js', 'Docs/SETUP.md', 'LICENSE']), []);
  assert.deepEqual(findUnwanted(['docs/SETUP.md', 'test/a.js', '.github/x.yml', '.superpowers/y', 'src/cli.js']), ['docs/SETUP.md', 'test/a.js', '.github/x.yml', '.superpowers/y']);
  assert.match(pkg.scripts.prepublishOnly, /check-pack/);
});

test('the pre-publish guard runs npm in a way that works on Windows too (npm is a .cmd shim there)', async () => {
  const { npmInvocation } = await import('../scripts/check-pack.mjs');
  // inside `npm publish`, npm tells child processes where it lives: run it with node, no shell needed
  const viaExecpath = npmInvocation({ npm_execpath: '/usr/lib/node_modules/npm/bin/npm-cli.js' }, 'win32');
  assert.equal(viaExecpath.cmd, process.execPath);
  assert.deepEqual(viaExecpath.args.slice(0, 2), ['/usr/lib/node_modules/npm/bin/npm-cli.js', 'pack']);
  assert.notEqual(viaExecpath.shell, true);
  // run by hand on Windows: go through the shell so npm.cmd resolves
  assert.equal(npmInvocation({}, 'win32').shell, true);
  assert.equal(npmInvocation({}, 'linux').shell, false);
  assert.equal(npmInvocation({}, 'linux').cmd, 'npm');
});
