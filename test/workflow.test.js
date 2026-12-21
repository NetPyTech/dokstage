import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const wf = read('../templates/workflow/dokstage-staging.yml');
const versions = JSON.parse(read('../templates/versions.json'));

function runBodies(text) {
  const lines = text.split('\n');
  const bodies = [];
  lines.forEach((line, i) => {
    const m = /^(\s*)(?:- )?run:\s*(.*)$/.exec(line);
    if (!m) return;
    if (/^[|>]/.test(m[2])) {
      const indent = m[1].length;
      const body = [];
      for (let j = i + 1; j < lines.length && (lines[j].trim() === '' || lines[j].search(/\S/) > indent); j++) body.push(lines[j]);
      bodies.push(body.join('\n'));
    } else bodies.push(m[2]);
  });
  return bodies;
}

test('workflow never uses pull_request_target and never touches /tmp', () => {
  assert.doesNotMatch(wf, /pull_request_target/);
  assert.doesNotMatch(wf, /\/tmp\//);
});

test('every uses: is a 40-hex SHA or a {{action:...}} placeholder', () => {
  const uses = [...wf.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
  assert.ok(uses.length >= 2);
  for (const u of uses) assert.match(u, /^(\{\{action:[\w./-]+\}\}|[\w./-]+@[0-9a-f]{40})$/, u);
});

test('every container image is a {{image:...}} placeholder', () => {
  for (const m of wf.matchAll(/docker run[^\n]*/g)) assert.match(m[0], /\{\{image:[\w-]+\}\}/, m[0]);
});

test('every placeholder resolves in versions.json to a pinned value', () => {
  for (const [, kind, key] of wf.matchAll(/\{\{(action|image|tool):([\w./-]+)\}\}/g)) {
    const v = versions[`${kind}s`]?.[key];
    assert.ok(v, `${kind}:${key} missing from versions.json`);
    if (kind === 'action') assert.match(v, /^[0-9a-f]{40}$/);
    if (kind === 'image') assert.match(v, /@sha256:[0-9a-f]{64}$/);
  }
});

test('no run: body interpolates ${{ ... }} expressions (values go through env:)', () => {
  for (const b of runBodies(wf)) assert.doesNotMatch(b, /\$\{\{/, b.slice(0, 80));
});

test('workflow contains every stage name from the spec', () => {
  for (const s of ['Semgrep report', 'Config check', 'Secrets scan', 'Dependency scan', 'SAST (Semgrep)', 'Docker/IaC scan', 'Workflow security',
    'Lint, typecheck and build', 'Steps after all checks', 'Dokploy deploy', 'Health check', 'Steps after health check', 'Notify']) {
    assert.ok(wf.includes(s), s);
  }
});

test('stages gate on the staging branch variable and fail loudly when it is unset', () => {
  assert.match(wf, /github\.ref == format\('refs\/heads\/\{0\}', vars\.STAGING_BRANCH\)/);
  assert.match(wf, /STAGING_BRANCH/);
  const gate = wf.slice(wf.indexOf('\n  gate:'), wf.indexOf('\n  staging:'));
  assert.match(gate, /exit 1/);
});

test('config check names each missing value', () => {
  for (const n of ['STAGING_BRANCH', 'DOKPLOY_URL', 'DOKPLOY_API_KEY', 'DOKPLOY_APPLICATION_ID', 'HEALTH_URL', 'DEPLOY_TIMEOUT_MINUTES']) assert.ok(wf.includes(n), n);
});

test('both jobs run on vars.STAGING_RUNNER with an ubuntu-latest default', () => {
  // the gate too: with a self-hosted runner, a run must need no GitHub-hosted (billed) minutes
  const runsOn = wf.split('\n').filter((l) => /^\s+runs-on:/.test(l)).map((l) => l.trim());
  assert.deepEqual(runsOn, Array(2).fill("runs-on: ${{ vars.STAGING_RUNNER || 'ubuntu-latest' }}"));
});

test('scanners are marked --scan, so a crashed tool is not mistaken for findings', () => {
  const line = (name) => wf.split('\n').find((l) => l.includes(`stage.mjs" "${name}`));
  for (const n of ['Dependency scan', 'SAST (Semgrep)', 'Docker/IaC scan']) assert.match(line(n), /--scan/, n);
});

test('lint-build.sh is valid bash', async () => {
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync('bash', ['-n', fileURLToPath(new URL('../templates/runtime/lint-build.sh', import.meta.url))]);
  assert.equal(r.status, 0, String(r.stderr));
});

test('Gitleaks prints each finding (-v) with secrets redacted, so a failure is actionable', () => {
  const line = wf.split('\n').find((l) => l.includes('stage.mjs" "Secrets scan (Gitleaks)') && l.includes('docker run'));
  assert.match(line, /gitleaks\}\}|gitleaks@/);
  assert.match(line, /\sgit\s[^\n]*-v\b/);
  assert.match(line, /--redact/);
});

test('checkout does not persist credentials (zizmor artipacked)', () => {
  const block = wf.slice(wf.indexOf('{{action:actions/checkout}}'), wf.indexOf('{{action:actions/setup-node}}'));
  assert.match(block, /persist-credentials:\s*false/);
});

test('each toJSON(secrets) is an explicit, documented zizmor exception', () => {
  const lines = wf.split('\n').filter((l) => l.includes('toJSON(secrets)'));
  assert.equal(lines.length, 7);
  for (const l of lines) assert.match(l, /# zizmor: ignore\[overprovisioned-secrets\]/);
});

test('Gitleaks uses the merged config (repo allowlist + dokstage credential rule)', () => {
  const idx = wf.indexOf('name: Secrets scan (Gitleaks)');
  const block = wf.slice(idx, wf.indexOf('name: Secrets scan (TruffleHog)'));
  assert.match(block, /node "\$RUNNER_TEMP\/dokstage-runtime\/gitleaks-config\.mjs"/);
  assert.match(block, /--config \/dokstage\/gitleaks\.toml/);
  assert.match(block, /\$RUNNER_TEMP\/dokstage\/gitleaks\.toml:\/dokstage\/gitleaks\.toml:ro/);
});

test('Semgrep also reports WARNING/INFO findings in a separate non-blocking stage, before the ERROR gate', () => {
  const report = wf.split('\n').find((l) => l.includes('stage.mjs" "Semgrep report'));
  assert.ok(report, 'report stage missing');
  assert.match(report, /--scan/);
  assert.match(report, /--severity=WARNING/);
  assert.match(report, /--severity=INFO/);
  assert.doesNotMatch(report, /--error/);
  assert.ok(wf.indexOf('Semgrep report') < wf.indexOf('stage.mjs" "SAST (Semgrep)"'));
});

test('both jobs have a timeout', () => {
  assert.match(wf.slice(wf.indexOf('\n  gate:'), wf.indexOf('\n  staging:')), /timeout-minutes:\s*\d+/);
});

test('TruffleHog output is stripped of the raw secret it prints for verified hits', () => {
  const line = wf.split('\n').find((l) => l.includes('stage.mjs" "Secrets scan (TruffleHog)'));
  assert.match(line, /--hide=/);
  assert.match(line, /Raw result/);
});

test('the config check runs through stage.mjs (so a failure is named in the email) and OSV tolerates "no lockfiles"', () => {
  assert.ok(wf.split('\n').some((l) => l.includes('stage.mjs" "Config check"') && l.includes('config-check.mjs')));
  const osv = wf.split('\n').find((l) => l.includes('stage.mjs" "Dependency scan'));
  assert.match(osv, /--ok-exit=128/);
});

test('the generated pipeline does not restore a package-manager cache (it runs npm ci itself)', () => {
  const block = wf.slice(wf.indexOf('{{action:actions/setup-node}}'), wf.indexOf('name: Config check'));
  assert.match(block, /package-manager-cache:\s*false/);
});

test('the gate matches the branch ref only (a tag named like the branch must not deploy)', () => {
  assert.match(wf, /github\.ref == format\('refs\/heads\/\{0\}', vars\.STAGING_BRANCH\)/);
});

test('every scanner container mounts the workspace read-only', () => {
  for (const l of wf.split('\n').filter((x) => x.includes('docker run'))) assert.match(l, /-v "\$PWD:[\w/]+:ro"|-v "\$PWD:[\w/]+:ro /, l);
});

test('both jobs have a timeout; runBodies sees folded (>) blocks; the config-check names are inside the Config check step', () => {
  assert.match(wf.slice(wf.indexOf('\n  staging:')), /timeout-minutes:\s*\d+/);
  assert.match(wf.slice(wf.indexOf('\n  gate:'), wf.indexOf('\n  staging:')), /timeout-minutes:\s*\d+/);
  const check = wf.slice(wf.indexOf('name: Config check'), wf.indexOf('name: Secrets scan (Gitleaks)'));
  for (const n of ['STAGING_BRANCH', 'DOKPLOY_URL', 'DOKPLOY_API_KEY', 'DOKPLOY_APPLICATION_ID', 'HEALTH_URL', 'DEPLOY_TIMEOUT_MINUTES']) assert.ok(check.includes(n), n);
  assert.deepEqual(runBodies('steps:\n  - run: >\n      echo ${{ github.event.head_commit.message }}\n').filter((b) => b.includes('${{')).length, 1);
});

test('Trivy uses its own findings exit code (3) so a Trivy crash (exit 1) is a tool failure, not "findings"', () => {
  const line = wf.split('\n').find((l) => l.includes('stage.mjs" "Docker/IaC scan'));
  assert.match(line, /--exit-code 3/);
  assert.match(line, /--findings-exit=3/);
});

test('Gitleaks, TruffleHog and zizmor run as scans with their own findings codes, so a tool failure is not reported as findings', () => {
  const line = (s) => wf.split('\n').find((l) => l.includes(`stage.mjs" "${s}`) && l.includes('docker run'));
  assert.match(line('Secrets scan (Gitleaks)'), /--scan --findings-exit=3 .*--exit-code 3/);
  assert.match(line('Secrets scan (TruffleHog)'), /--scan --findings-exit=183 .*--fail/);
  assert.match(line('Workflow security (zizmor)'), /--scan --findings-exit=11,12,13,14 /);
});

test('Dokstage scripts are copied out of the workspace before Config check, and no later step runs them from the workspace', () => {
  const staging = wf.slice(wf.indexOf('\n  staging:'));
  const copy = staging.indexOf('- name: Copy the Dokstage scripts out of the workspace');
  const config = staging.indexOf('- name: Config check');
  assert.ok(copy > 0 && copy < config, 'copy step must come before Config check');
  assert.ok(copy < staging.indexOf('- name: Lint, typecheck and build'), 'lint-build (which installs dependencies) must run after the copy');
  assert.match(staging.slice(copy, config), /cp -RL \.dokstage "\$RUNNER_TEMP\/dokstage-runtime"/);
  // after the copy, any workspace path to a Dokstage script could have been rewritten by a dependency's install script
  assert.doesNotMatch(staging.slice(config), /(^|[\s"=])\.dokstage\//m);
  assert.match(staging.slice(config), /run-steps\.mjs" --after=config-check --dir="\$RUNNER_TEMP\/dokstage-runtime\/steps"/);
});
