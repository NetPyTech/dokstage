import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const RAW = 'https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/';
const read = (f) => readFileSync(join(root, f), 'utf8');
const h2 = (text) => [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
const idx = (text, needle) => {
  const i = text.indexOf(needle);
  assert.ok(i >= 0, `missing: ${needle}`);
  return i;
};

const slug = (h) => h.toLowerCase().replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-');

test('README is the whole path in order: install -> GitHub CLI + login -> init -> runner -> check -> push -> tests -> next', () => {
  const t = read('README.md');
  const heads = h2(t);
  const want = ['Step 1', 'Step 2', 'Step 3', 'Step 4', 'Step 5', 'Step 6', 'Step 7', 'What next'];
  let last = -1;
  for (const w of want) {
    const at = heads.findIndex((h) => h.startsWith(w));
    assert.ok(at > last, `"${w}" missing or out of order in: ${heads.join(' | ')}`);
    last = at;
  }
  const step = (n) => t.slice(idx(t, `## Step ${n}`), idx(t, n === 7 ? '## What next' : `## Step ${n + 1}`));
  // Step 1: the package, npm first, other ways listed
  for (const s of ['npm install -g dokstage', 'npx dokstage', 'npm install --save-dev dokstage', 'npx github:NetPyTech/dokstage', 'git clone', 'npm link']) assert.ok(step(1).includes(s), `step 1: ${s}`);
  // Step 2: GitHub CLI on every OS, then log in
  for (const s of ['brew install gh', 'winget install --id GitHub.cli', 'https://cli.github.com', 'gh auth login', 'gh auth status', 'Linux', 'macOS', 'Windows']) assert.ok(step(2).includes(s), `step 2: ${s}`);
  // Step 3: init, interactive first, env-var form for both shells
  for (const s of ['dokstage init', '$env:DOKPLOY_URL', 'export DOKPLOY_URL', 'dokstage init --yes']) assert.ok(step(3).includes(s), `step 3: ${s}`);
  // Step 4: where it runs
  for (const s of ['GitHub-hosted', 'config.sh', 'svc.sh install', '--labels', '/opt/runners/', 'fresh token', 'several repositories', 'not the runner name', 'gh variable set STAGING_RUNNER', 'trust boundary']) assert.ok(step(4).includes(s), `step 4: ${s}`);
  // order of the commands in the file
  const order = ['npm install -g dokstage', 'gh auth login', 'dokstage init', 'config.sh', 'dokstage doctor', 'git push origin'];
  order.reduce((prev, cmd) => { const at = t.indexOf(cmd, prev); assert.ok(at > prev || (prev === 0 && at >= 0), `"${cmd}" is out of order`); return at; }, 0);
  for (const s of t.split(/^## /m).filter((x) => /^Step [2-9]/.test(x))) assert.match(s, /\*\*You should see/, `no check in "${s.split('\n')[0]}"`);
  // professional extras
  for (const h of ['What you need', 'Supported platforms', 'FAQ', 'Third-party tools', 'Contributing', 'License']) assert.ok(heads.some((x) => x.startsWith(h)), `heading: ${h}`);
  assert.equal(/expected to work/i.test(t.slice(idx(t, '## Supported platforms'), idx(t, '## Step 1'))), false, 'platform table says yes, not "expected to work"');
  // contents list: every anchor matches a real heading
  const toc = t.slice(idx(t, '## Contents'), idx(t, '## What you need'));
  const anchors = [...toc.matchAll(/\]\(#([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(anchors.length >= 8, 'contents list');
  const slugs = new Set([...t.matchAll(/^#{2,3} (.+)$/gm)].map((m) => slug(m[1])));
  for (const a of anchors) assert.ok(slugs.has(a), `contents link #${a} matches no heading`);
  for (const s of ['github.com/NetPyTech/dokstage', 'netpy.in', 'MIT', 'not affiliated with or endorsed by Dokploy or GitHub', 'TruffleHog', 'AGPL-3.0', 'dokploy apps', 'Docs/RUNNER.md', 'Docs/SETUP.md', 'Docs/PIPELINE.md', 'Docs/STEPS.md', 'Docs/ARCHITECTURE.md', 'Docs/CODEBASE.md', 'Docs/DEVELOPMENT.md']) assert.ok(t.includes(s), s);
  for (const s of ['npx github:<owner>', 'UNLICENSED', 'GETTING-STARTED']) assert.equal(t.includes(s), false, s);
  assert.ok(t.split('\n').length <= 720, `README has ${t.split('\n').length} lines`);
});

test('there is a single guide: no separate getting-started file to keep in sync', () => {
  assert.equal(existsSync(join(root, 'Docs/GETTING-STARTED.md')), false);
});

test('RUNNER chapter: one repo, several repos on one VM, org-level, upkeep, removal, troubleshooting', () => {
  const t = read('Docs/RUNNER.md');
  const heads = h2(t);
  for (const h of ['Choose a runner', 'Set up a runner for one repository', 'Run several repositories on one VM', 'Share one runner across an organization', 'Keep runners healthy', 'Remove a runner', 'Troubleshooting']) {
    assert.ok(heads.some((x) => x.startsWith(h)), `heading: ${h}`);
  }
  for (const s of ['one folder per runner', 'unique name', 'actions.runner.', 'svc.sh install', 'config.sh', 'short-lived', 'one job at a time', 'effectively root',
    './run.sh', '--labels', '/opt/runners/', 'runner group', 'journalctl', 'svc.sh uninstall', 'config.sh remove', 'untrusted', 'not the runner name']) assert.ok(t.includes(s), s);
  const multi = t.slice(idx(t, '## Run several repositories on one VM'), idx(t, '## Share one runner across an organization'));
  for (const s of ['/opt/runners/', 'fresh token', 'three', 'parallel']) assert.ok(multi.includes(s), `multi-repo section: ${s}`);
});

test('SETUP is reference only: no runner install steps, links to the guide and the runner chapter, keeps the config tables', () => {
  const t = read('Docs/SETUP.md');
  for (const s of ['config.sh', 'svc.sh']) assert.equal(t.includes(s), false, `${s} belongs in RUNNER.md`);
  for (const s of ['../README.md', 'RUNNER.md', 'DOKPLOY_APPLICATION_ID', 'what blocks a deploy', 'DEPLOY_TIMEOUT_MINUTES', 'repository root', 'org-level', '--on-runner', 'Rotating']) assert.ok(t.includes(s), s);
  assert.ok(t.split('\n').length < 150, `SETUP has ${t.split('\n').length} lines`);
});

test('Docs index starts with the guide; DEVELOPMENT holds local install and publishing', () => {
  const idxText = read('Docs/README.md');
  assert.ok(idxText.indexOf('../README.md') < idxText.indexOf('RUNNER.md'));
  assert.ok(idxText.indexOf('RUNNER.md') < idxText.indexOf('SETUP.md'));
  assert.ok(idxText.includes('RUNNER.md'));
  const dev = read('Docs/DEVELOPMENT.md');
  for (const s of ['npm link', 'npm unlink -g dokstage', 'EACCES', 'npm pack', '--provenance', 'check-pack']) assert.ok(dev.includes(s), s);
});

test('release workflow publishes with npm provenance', () => {
  const wf = read('.github/workflows/release.yml');
  assert.match(wf, /id-token:\s*write/);
  assert.match(wf, /npm publish --provenance --access public/);
});

test('runner instructions warn about the "mkdir actions-runner" line on GitHub\'s page, and avoid interactive prompts', () => {
  for (const f of ['README.md', 'Docs/RUNNER.md']) {
    const t = read(f);
    assert.match(t, /skip the (first line|"Create a folder" step)/i, `${f}: must say to skip GitHub's mkdir/cd line`);
    assert.ok(t.includes('mkdir actions-runner'), `${f}: name the line to skip`);
    assert.ok(t.includes('--unattended'), `${f}: config.sh should run without prompts`);
  }
});

test('docs tell the truth about runner isolation: runners on one VM share a trust boundary', () => {
  const runner = read('Docs/RUNNER.md');
  assert.equal(/do not see each other's files/i.test(runner), false, 'false isolation claim');
  for (const s of ['share one trust boundary', 'one VM per trust boundary', 'selected repositories', 'custom label', 'same Unix user']) assert.ok(runner.includes(s), `RUNNER.md: ${s}`);
  const readme = read('README.md');
  const multi = readme.slice(idx(readme, '### 4b.'), idx(readme, '## Step 5'));
  assert.ok(multi.includes('trust boundary'), 'README 2b needs the trust warning');
  assert.ok(multi.includes('same user') || multi.includes('same Unix user'));
});

test('release workflow: publish only from an approved environment and only commits that are on main', () => {
  const wf = read('.github/workflows/release.yml');
  assert.match(wf, /environment:\s*npm/);
  assert.match(wf, /fetch-depth:\s*0/);
  assert.match(wf, /merge-base --is-ancestor/);
  const dev = read('Docs/DEVELOPMENT.md');
  for (const s of ['environment', 'required reviewers', 'on `main`']) assert.ok(dev.includes(s), `DEVELOPMENT.md: ${s}`);
});

test('docs cover what trips people up: Auto Deploy, fresh step files, EACCES fix, turning email off, Trivy exit code', () => {
  const readme = read('README.md');
  assert.ok(readme.includes('Auto Deploy'), 'README must say to switch off Dokploy Auto Deploy');
  assert.match(readme.slice(idx(readme, '## What you need'), idx(readme, '## Supported platforms')), /Auto Deploy/);
  const step7 = readme.slice(idx(readme, '## Step 7'), idx(readme, '## What next'));
  for (const s of ['run is empty', 'STAGING_DATABASE_URL']) assert.ok(step7.includes(s), `step 7: ${s}`);
  assert.ok(readme.includes('gh secret delete RESEND_API_KEY'), 'how to turn email off later');
  const dev = read('Docs/DEVELOPMENT.md');
  assert.ok(dev.includes('npm config set prefix'), 'EACCES fix must be on the page README links to');
  assert.equal(dev.includes('SETUP.md#installing-dokstage'), false, 'dead anchor');
  assert.ok(read('Docs/PIPELINE.md').includes('--exit-code 3'));
  assert.equal(/config --exit-code 1/.test(read('Docs/PIPELINE.md')), false, 'stale Trivy exit code');
});

test('.gitignore hides only the private design notes, never the published Docs/ folder (case-insensitive file systems!)', () => {
  const lines = read('.gitignore').split('\n').map((l) => l.trim());
  assert.equal(lines.includes('docs/'), false, 'a bare docs/ also matches Docs/ on macOS and Windows');
  assert.ok(lines.includes('/docs/superpowers/'));
  assert.ok(lines.includes('.private-markers'));
});

test('the README shows the Dokstage logo (light and dark), and the logo files are safe, self-contained SVGs', () => {
  const readme = read('README.md');
  for (const f of ['assets/logo.svg', 'assets/logo-dark.svg', 'assets/logo-icon.svg', 'assets/social-preview.svg']) {
    assert.ok(existsSync(join(root, f)), `${f} is missing`);
    const svg = read(f);
    assert.ok(svg.startsWith('<svg') && svg.includes('<title id="t">Dokstage</title>'), `${f}: must be a titled Dokstage SVG`);
    assert.equal(/<script|<foreignObject|<image|href=["']https?:|on\w+=/i.test(svg), false, `${f}: no scripts or external references`);
  }
  // absolute, so the logo also shows on npmjs.com; never a signed private-user-images link (it expires in 5 minutes) or a user-attachments one (private until proven public)
  assert.ok(readme.includes('<source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/logo-dark.svg">'));
  assert.ok(readme.includes('<img src="https://raw.githubusercontent.com/NetPyTech/dokstage/main/assets/logo.svg" alt="Dokstage"'));
  // the one exception is the intro video: GitHub only plays a video inline from a user-attachments link, and this one was checked to be public
  const video = 'https://github.com/user-attachments/assets/39241c5d-3315-4f7d-8b7e-79f6584eaf08';
  assert.ok(readme.includes(`\n\n${video}\n\n## Quick start\n`), 'the intro video needs its own line above Quick start, or GitHub shows a plain link');
  assert.equal(/private-user-images|jwt=|user-attachments/.test(readme.replace(video, '')), false, 'a signed, expiring image link is in the README');
  assert.ok(existsSync(join(root, 'assets/social-preview.png')), 'GitHub social preview must be a PNG');
});

test('search basics: a real text H1 with the product and what it does, a plain description, a title on every doc page', () => {
  const readme = read('README.md');
  assert.match(readme, /<h1[^>]*>[^<]*Dokstage[^<]*Dokploy[^<]*<\/h1>/, 'README needs a text H1 (the logo alone is only an image)');
  const intro = readme.slice(0, idx(readme, '## Quick start'));
  for (const s of ['CI/CD', 'GitHub Actions', 'open-source', 'Dokploy']) assert.ok(intro.includes(s), `README intro should say "${s}"`);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.description.length <= 160, 'description is cut off in search results past ~160 characters');
  for (const k of ['dokploy', 'staging', 'ci-cd', 'github-actions']) assert.ok(pkg.keywords.includes(k), `keyword ${k}`);
  assert.equal(new Set(pkg.keywords).size, pkg.keywords.length, 'duplicate keyword');
  const titles = [];
  for (const f of ['README.md', 'RUNNER.md', 'SETUP.md', 'PIPELINE.md', 'STEPS.md', 'EMAIL.md', 'ARCHITECTURE.md', 'CODEBASE.md', 'DEVELOPMENT.md'].map((x) => (x === 'README.md' ? 'Docs/README.md' : `Docs/${x}`))) {
    const h1 = read(f).match(/^# (.+)$/m)?.[1];
    assert.ok(h1 && h1.length >= 25 && h1.length <= 90, `${f}: title "${h1}" should be descriptive (25-90 characters)`);
    titles.push(h1);
  }
  assert.equal(new Set(titles).size, titles.length, 'every page needs its own title');
  assert.equal(/Step 2 of the \[README\]/.test(read('Docs/RUNNER.md')), false, 'stale README step number');
});

test('README says how to uninstall: the command, and the pipeline with its secrets and variables', () => {
  const t = read('README.md');
  const u = t.slice(idx(t, '## Uninstall'), idx(t, '## Third-party tools'));
  for (const c of ['npm uninstall -g dokstage', 'npm unlink -g dokstage', 'git rm -r .github/workflows/dokstage-staging.yml .dokstage', 'gh secret delete DOKPLOY_API_KEY', 'gh variable delete STAGING_RUNNER', 'Docs/RUNNER.md#remove-a-runner']) assert.ok(u.includes(c), c);
  // every secret/variable the docs list is covered, so nothing is left behind
  const names = [...read('Docs/SETUP.md').matchAll(/^\| `([A-Z_]+)` \| (secret|variable) \|/gm)];
  assert.ok(names.length >= 11);
  for (const [, n, kind] of names) assert.ok(u.includes(`gh ${kind} delete ${n}`), `uninstall misses ${kind} ${n}`);
});

test('"How it works" shows the pipeline diagram (light and dark, safe SVGs) and keeps the text version for screen readers', () => {
  const readme = read('README.md');
  const how = readme.slice(idx(readme, '## How it works'), idx(readme, '## Security'));
  assert.match(how, /<source media="\(prefers-color-scheme: dark\)" srcset="https:\/\/raw\.githubusercontent\.com\/NetPyTech\/dokstage\/main\/assets\/pipeline-flow-dark\.svg">/);
  assert.match(how, /<img src="https:\/\/raw\.githubusercontent\.com\/NetPyTech\/dokstage\/main\/assets\/pipeline-flow\.svg" alt="Dokstage pipeline: [^"]{80,}"/, 'the image needs real alt text');
  assert.ok(how.includes('<summary><strong>Same flow as text</strong></summary>') && how.includes('gate -> config check'), 'text version kept');
  for (const f of ['assets/pipeline-flow.svg', 'assets/pipeline-flow-dark.svg']) {
    const svg = read(f);
    assert.ok(svg.startsWith('<svg') && svg.includes('<title id="t">Dokstage pipeline flow</title>') && svg.includes('<desc id="d">'), `${f}: titled and described`);
    assert.equal(/<script|<foreignObject|<image|href=["']https?:|on\w+=/i.test(svg), false, `${f}: no scripts or external references`);
    for (const s of ['Gitleaks', 'TruffleHog', 'OSV-Scanner', 'Semgrep', 'Trivy', 'zizmor', 'Deploy to Dokploy', 'Health check', 'Email report']) assert.ok(svg.includes(s), `${f}: ${s}`);
  }
});

test('every FAQ entry is a dropdown with the question as its title', () => {
  const t = read('README.md');
  const faq = t.slice(idx(t, '## FAQ'), idx(t, '## Uninstall'));
  const n = (faq.match(/<details>/g) || []).length;
  assert.ok(n >= 11, `only ${n} dropdowns`);
  assert.equal((faq.match(/<\/details>/g) || []).length, n);
  assert.equal((faq.match(/<summary><strong>[^<]+<\/strong><\/summary>\n\n/g) || []).length, n, 'blank line after each summary, or the answer will not render');
  assert.equal(/^\*\*[^*]+\*\* /m.test(faq), false, 'a FAQ entry is still plain text');
});

test('the setup and runner-layout boards are used in the README (and RUNNER.md), as safe light and dark SVGs', () => {
  const readme = read('README.md');
  const quick = readme.slice(idx(readme, '## Quick start'), idx(readme, '## Contents'));
  assert.match(quick, /<source media="\(prefers-color-scheme: dark\)" srcset="https:\/\/raw\.githubusercontent\.com\/NetPyTech\/dokstage\/main\/assets\/setup-flow-dark\.svg">/);
  assert.match(quick, /<img src="https:\/\/raw\.githubusercontent\.com\/NetPyTech\/dokstage\/main\/assets\/setup-flow\.svg" alt="Dokstage setup flow: [^"]{100,}"/);
  const multi = readme.slice(idx(readme, '### 4b.'), idx(readme, '## Step 5'));
  assert.match(multi, /srcset="https:\/\/raw\.githubusercontent\.com\/NetPyTech\/dokstage\/main\/assets\/runner-flow-dark\.svg"/);
  assert.match(multi, /<img src="https:\/\/raw\.githubusercontent\.com\/NetPyTech\/dokstage\/main\/assets\/runner-flow\.svg" alt="Several repositories on one Linux VM: [^"]{100,}"/);
  assert.ok(multi.includes('/opt/runners/') && multi.includes('Same layout as text'), 'text version kept');
  const runner = read('Docs/RUNNER.md');
  assert.ok(runner.includes(`srcset="${RAW}runner-flow-dark.svg"`) && runner.includes(`src="${RAW}runner-flow.svg"`), 'RUNNER.md uses the diagram (path is relative to Docs/)');
  for (const [f, title, words] of [
    ['setup-flow', 'Dokstage setup flow', ['npm install -g dokstage', 'gh auth login', 'dokstage init', 'dokstage doctor', 'git push origin staging', 'dokstage add test']],
    ['runner-flow', 'Dokstage runner layout', ['/opt/runners/api', '/opt/runners/web', '/opt/runners/worker', 'trust boundary', 'one job at a time'.replace('one', 'One')]],
  ]) {
    for (const file of [`assets/${f}.svg`, `assets/${f}-dark.svg`]) {
      const svg = read(file);
      assert.ok(svg.startsWith('<svg') && svg.includes(`<title id="t">${title}</title>`) && svg.includes('<desc id="d">'), `${file}: titled and described`);
      assert.equal(/<script|<foreignObject|<image|href=["']https?:|on\w+=/i.test(svg), false, `${file}: no scripts or external references`);
      for (const w of words) assert.ok(svg.includes(w), `${file}: ${w}`);
    }
  }
});

test('the docs and the diagram say a push to any other branch stops at the gate', () => {
  const how = read('README.md').slice(idx(read('README.md'), '## How it works'), idx(read('README.md'), '## Security'));
  assert.match(how, /gate\*\*: if the pushed branch is not the one named in `STAGING_BRANCH`, the run stops there/);
  assert.ok(read('assets/pipeline-flow.svg').includes('Any other branch') && read('assets/pipeline-flow-dark.svg').includes('no scan, no deploy'));
  const wf = read('templates/workflow/dokstage-staging.yml');
  assert.match(wf, /if: needs\.gate\.outputs\.is_staging == 'true'/, 'the claim must match the workflow');
});

test('CODEBASE.md mentions every source, template, script and test file, and the CLI commands match the docs', () => {
  const map = read('Docs/CODEBASE.md');
  const walk = (d) => readdirSync(join(root, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  const missing = ['bin', 'src', 'templates', 'scripts', 'test'].flatMap(walk).filter((f) => !map.includes(f.split('/').pop()));
  assert.deepEqual(missing, [], `Docs/CODEBASE.md does not mention: ${missing.join(', ')}`);
  const registry = read('src/commands/index.js');
  for (const c of ['init', 'add', 'steps', 'doctor', 'upgrade', 'dokploy', 'skill']) {
    assert.ok(registry.includes(c), `command ${c} is gone from the registry`);
    assert.ok(read('README.md').includes(`dokstage ${c}`), `README does not mention dokstage ${c}`);
  }
});

test('every image in the README and docs is an absolute raw.githubusercontent.com link to a file that exists (relative paths do not render on npmjs.com)', () => {
  for (const f of ['README.md', ...readdirSync(join(root, 'Docs')).filter((x) => x.endsWith('.md')).map((x) => `Docs/${x}`)]) {
    const t = read(f);
    assert.equal(/(?:src|srcset)="(?!https:)[^"]*\.(svg|png)"/.test(t), false, `${f} has a relative image path`);
    assert.equal(/!\[[^\]]*\]\((?!https:)[^)]*\.(svg|png)\)/.test(t), false, `${f} has a relative markdown image`);
    for (const m of t.matchAll(/https:\/\/raw\.githubusercontent\.com\/NetPyTech\/dokstage\/main\/(assets\/[\w.-]+\.(?:svg|png))/g)) assert.ok(existsSync(join(root, m[1])), `${f}: ${m[1]} is missing from assets/`);
  }
});

test('the dokstage skill is valid, current and never asks for secrets in chat', async () => {
  const text = read('skills/dokstage/SKILL.md');
  const front = text.split('---')[1] ?? '';
  assert.match(front, /^name: dokstage$/m);
  const description = front.match(/^description: (.+)$/m)?.[1] ?? '';
  assert.ok(description.length >= 1 && description.length <= 1024, `description length ${description.length}`);
  const { commands } = await import('../src/commands/index.js');
  for (const [, c] of text.matchAll(/`dokstage (\w+)/g)) assert.ok(Object.hasOwn(commands, c), `the skill names a command that does not exist: dokstage ${c}`);
  for (const [doc] of text.matchAll(/Docs\/[A-Z]+\.md/g)) assert.ok(existsSync(join(root, doc)), `the skill points to a missing doc: ${doc}`);
  for (const s of ['npm view dokstage version', 'dokstage skill', 'dokstage upgrade', 'dokstage init --dry-run', 'dokstage doctor', 'dokstage add', 'Auto Deploy', 'gh secret set', 'Docs/RUNNER.md', 'Docs/TROUBLESHOOTING.md', 'github.com/NetPyTech/dokstage']) assert.ok(text.includes(s), `the skill should mention: ${s}`);
  assert.match(text, /never ask[^.]*(secret|API key|password)/i);
  assert.ok(text.split('\n').length <= 500, 'the skill must stay small: details belong in Docs/');
});

test('README has a quick start for coding agents, between Quick start and Contents', () => {
  const t = read('README.md');
  const at = idx(t, '## Quick start with your AI coding agent');
  assert.ok(at > idx(t, '## Quick start\n') && at < idx(t, '## Contents'), 'section out of place');
  const section = t.slice(at, idx(t, '## Contents'));
  for (const s of ['npx dokstage@latest skill', 'npx skills add NetPyTech/dokstage', '.kiro/skills', '```']) assert.ok(section.includes(s), `agent quick start: ${s}`);
  assert.ok(t.slice(idx(t, '## Contents'), idx(t, '## What you need')).includes('(#quick-start-with-your-ai-coding-agent)'), 'contents link');
});

test('SETUP.md lists every value init reads, and how to set DEPLOY_TIMEOUT_MINUTES', () => {
  const t = read('Docs/SETUP.md');
  const start = idx(t, '## Every value init reads');
  const end = t.indexOf('\n## ', start + 1);
  const section = t.slice(start, end < 0 ? undefined : end);
  for (const s of ['DOKPLOY_URL', 'DOKPLOY_API_KEY', 'DOKPLOY_PROJECT', 'DOKPLOY_APP', 'HEALTH_URL', 'STAGING_BRANCH', 'STAGING_RUNNER', 'DOKPLOY_ENVIRONMENT', 'APP_DIR_', 'HEALTH_URL_', 'MAIL_PROVIDER', 'RESEND_API_KEY', 'MAIL_FROM', 'MAIL_TO', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'RESEND_FROM_EMAIL', 'RESEND_TO_EMAILS', 'gh variable set DEPLOY_TIMEOUT_MINUTES']) assert.ok(section.includes(s), `SETUP.md init values: ${s}`);
});

test('final-review fixes: dry run without secrets, safe Kiro copy, quoted values, Node check, upgrade asks, positions and flags exist', async () => {
  const skill = read('skills/dokstage/SKILL.md');
  assert.match(skill, /DOKPLOY_URL=https:\/\/placeholder DOKPLOY_API_KEY=placeholder [^\n]*dokstage init --yes --dry-run/, 'the agent runs the dry run itself, with placeholder secrets');
  assert.match(skill, /node --version/);
  assert.match(skill, /Ask before[^\n]*`dokstage upgrade`/);
  assert.match(skill, /DOKPLOY_APP='[^']+'/, 'example values are quoted (app names can contain spaces)');
  const { POSITIONS } = await import('../templates/runtime/steps.mjs');
  const ids = new Set(POSITIONS.map((p) => p.id));
  for (const [, at] of skill.matchAll(/--after=([a-z-]+)/g)) assert.ok(ids.has(at), `unknown position in the skill: ${at}`);
  const cli = read('src/cli.js');
  for (const [, f] of skill.matchAll(/`dokstage \w+[^`]*?--([a-z-]+)/g)) assert.ok(cli.includes(`'${f}'`), `unknown flag in the skill: --${f}`);
  const readme = read('README.md');
  assert.ok(readme.includes('mkdir -p .kiro/skills && cp -r ~/.agents/skills/dokstage .kiro/skills/'), 'Kiro copy must create the folder');
  const setup = read('Docs/SETUP.md');
  assert.ok(!setup.includes('or already saved in GitHub from an earlier run'), 'secrets cannot be read back from GitHub');
  assert.ok(!setup.includes('the health URL is required with `--yes`'), 'the per-app health URL is always required');
});
