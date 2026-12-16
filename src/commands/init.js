import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createClient as defaultCreateClient } from '../../templates/runtime/dokploy.mjs';
import { parseApps } from '../../templates/runtime/apps.mjs';
import { isHttpUrl } from '../../templates/runtime/config-check.mjs';
import { splitRecipients } from '../../templates/runtime/notify.mjs';
import { addressOf } from '../../templates/runtime/smtp.mjs';
import { createGh, isGithubHostedLabel } from '../lib/github.js';
import { buildBundle, installFiles } from '../lib/templates.js';
import { findBrokenGitlinks, gitlinkFix, repoRootProblem } from '../lib/git.js';
import { CLI_VERSION, compareVersions } from './upgrade.js';

const REQUIRED = ['DOKPLOY_URL', 'DOKPLOY_API_KEY', 'DOKPLOY_PROJECT', 'DOKPLOY_APP', 'HEALTH_URL'];
const QUESTIONS = {
  DOKPLOY_URL: ['Dokploy URL (e.g. https://dokploy.example.com)'],
  DOKPLOY_API_KEY: ['Dokploy API key (Settings > Profile > API/CLI)', { secret: true }],
  DOKPLOY_PROJECT: ['Dokploy project name'],
  DOKPLOY_APP: ['Dokploy application name (several in one repo: comma separated)'],
  HEALTH_URL: ['Staging health URL to probe after deploy'],
  STAGING_BRANCH: ['Staging branch', { default: 'staging' }],
  STAGING_RUNNER: ['Runner LABEL (ubuntu-latest, self-hosted, or a custom label; not the runner\'s name)', { default: 'ubuntu-latest' }],
};
// Email reports: the user picks a service, and only that service's questions follow.
const MAIL_ASK = 'Email reports through resend, gmail, smtp or none (blank = leave the email settings as they are)';
const TO = ['Send reports to (comma separated)'];
const MAIL_QUESTIONS = {
  resend: {
    RESEND_API_KEY: ['Resend API key', { secret: true }],
    MAIL_FROM: ['Send reports from (an address verified in Resend)'],
    MAIL_TO: TO,
  },
  gmail: {
    SMTP_USER: ['Gmail address to send from'],
    SMTP_PASSWORD: ['Gmail app password (create one at myaccount.google.com/apppasswords; not your normal password)', { secret: true }],
    MAIL_TO: TO,
  },
  smtp: {
    SMTP_HOST: ['SMTP host (e.g. smtp.office365.com)'],
    SMTP_PORT: ['SMTP port (465 = encrypted from the start, any other port uses STARTTLS)', { default: '587' }],
    SMTP_USER: ['SMTP user (blank if the server needs no login)', { optional: true }],
    SMTP_PASSWORD: ['SMTP password (blank if no login)', { secret: true, optional: true }],
    MAIL_FROM: ['Send reports from (e.g. ci@example.com)'],
    MAIL_TO: TO,
  },
};
const LEGACY_MAIL = { MAIL_FROM: 'RESEND_FROM_EMAIL', MAIL_TO: 'RESEND_TO_EMAILS' }; // the names used before other services were supported
// Not sensitive, so they are variables: as secrets GitHub would hide "smtp" or "587" everywhere in the job log.
const MAIL_VARIABLES = ['MAIL_PROVIDER', 'SMTP_HOST', 'SMTP_PORT'];
const MAIL_SECRETS = ['RESEND_API_KEY', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM', 'MAIL_TO'];
const DEFAULTS = { STAGING_BRANCH: 'staging', STAGING_RUNNER: 'ubuntu-latest' };
const SECRETS = ['DOKPLOY_URL', 'DOKPLOY_API_KEY'];
const VARIABLES = ['STAGING_BRANCH', 'STAGING_RUNNER', 'HEALTH_URL'];

// Returns { provider, values, error }. provider '' means "leave the email settings alone".
async function collectMail({ flags, env, io, saved }) {
  // old setups only had RESEND_*; with a provider already saved in the repo, a leftover RESEND_API_KEY must not replace it
  const guess = env.MAIL_PROVIDER ?? (env.RESEND_API_KEY && (!saved || saved === 'resend') ? 'resend' : undefined);
  const answer = flags.yes ? guess : await io.prompt(MAIL_ASK, { default: guess });
  const provider = String(answer ?? '').trim().toLowerCase();
  const fromEnv = (k) => env[k] ?? (provider === 'resend' && LEGACY_MAIL[k] ? env[LEGACY_MAIL[k]] : undefined);
  const known = Object.hasOwn(MAIL_QUESTIONS, provider); // not `constructor`, `toString` ...
  if (provider && provider !== 'none' && !known) return { error: `MAIL_PROVIDER must be resend, gmail, smtp or none (got "${provider}")` };
  const guessed = !!flags.yes && env.MAIL_PROVIDER === undefined && provider === 'resend'; // an old setup that only exports RESEND_API_KEY
  const values = {};
  for (const [k, [q, opts = {}]] of Object.entries(known ? MAIL_QUESTIONS[provider] : {})) {
    const def = fromEnv(k) ?? opts.default;
    values[k] = String((flags.yes ? def : await io.prompt(q, { ...opts, default: def })) ?? '').trim();
    if (!values[k] && !opts.optional) {
      if (guessed) return { provider: '', values: {}, remove: [], warn: `WARNING: RESEND_API_KEY is set but ${k} is not, so email was not set up. Set MAIL_FROM and MAIL_TO (or MAIL_PROVIDER=none to turn email off).` };
      return { error: `${k} is required to email reports through ${provider}` };
    }
  }
  if (provider === 'gmail') values.MAIL_FROM = String(fromEnv('MAIL_FROM') || values.SMTP_USER).trim();
  const bad = (k, why) => ({ error: `${k} ${why}` });
  if (provider === 'smtp' && !(/^\d+$/.test(values.SMTP_PORT) && +values.SMTP_PORT > 0 && +values.SMTP_PORT < 65536)) return bad('SMTP_PORT', `must be a port number such as 587 (got "${values.SMTP_PORT}")`);
  if (provider === 'smtp' && values.SMTP_USER && !values.SMTP_PASSWORD) return bad('SMTP_PASSWORD', 'is required when SMTP_USER is set');
  for (const k of ['MAIL_FROM', 'SMTP_USER']) {
    if (!values[k] || (k === 'SMTP_USER' && provider !== 'gmail')) continue;
    try { addressOf(values[k]); } catch { return bad(k, `is not a valid email address (got "${values[k]}")`); }
  }
  if (values.MAIL_TO !== undefined) {
    const { good, bad: wrong } = splitRecipients(values.MAIL_TO);
    if (wrong.length) return bad('MAIL_TO', `has an invalid address: ${wrong.join(', ')}`);
    if (!good.length) return bad('MAIL_TO', `has no valid email address (got "${values.MAIL_TO}")`);
  }
  if (provider) values.MAIL_PROVIDER = provider;
  // choosing a service replaces the old setup: secrets it does not use, or optional ones left blank, must not linger (a stale Gmail login would be sent to the new server)
  const remove = known ? MAIL_SECRETS.filter((k) => !values[k]) : [];
  return { provider, values, remove };
}

// "\," is a comma that belongs to the name
const appNames = (v) => String(v ?? '').split(/(?<!\\),/).map((s) => s.replaceAll('\\,', ',').trim()).filter(Boolean);
const joinNames = (names) => names.map((n) => n.replaceAll(',', '\\,')).join(', ');
const envKey = (name) => name.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
const isDir = (path) => !!statSync(path, { throwIfNoEntry: false })?.isDirectory();

// The folder as spelled on disk, or null. macOS and Windows accept any letter case; the Linux runner does not.
function onDisk(root, dir) {
  const found = [];
  for (const part of dir.split('/').filter((p) => p && p !== '.')) {
    const parent = join(root, ...found);
    const entries = isDir(parent) ? readdirSync(parent) : [];
    const hit = entries.includes(part) ? part : entries.find((e) => e.toLowerCase() === part.toLowerCase());
    if (!hit) return null;
    found.push(hit);
  }
  return isDir(join(root, ...found)) ? found.join('/') || '.' : null;
}

// The saved list, for offering its values again; a broken one is simply asked for afresh.
function savedApps(raw) {
  try {
    return parseApps({ DOKPLOY_APPS: raw }) ?? [];
  } catch {
    return [];
  }
}

// Folder and health URL for each of several apps. Returns { apps } (ids still empty) or { error }.
async function collectApps({ names, saved, flags, cwd, env, io }) {
  const apps = [];
  for (const name of names) {
    if (apps.some((a) => a.name.toLowerCase() === name.toLowerCase())) return { error: `application "${name}" is listed twice` };
    const key = envKey(name);
    const clash = flags.yes && apps.find((a) => envKey(a.name) === key);
    if (clash) return { error: `"${clash.name}" and "${name}" would both read APP_DIR_${key} and HEALTH_URL_${key}; run init without --yes` };
    const old = saved.find((a) => a.name.toLowerCase() === name.toLowerCase());
    const ask = async (question, def) => String((flags.yes ? def : await io.prompt(question, { default: def, optional: true })) ?? '').trim();
    let dir = await ask(`${name}: folder in this repo (. = the whole repo)`, env[`APP_DIR_${key}`] || old?.dir || onDisk(cwd, name) || '.');
    // blank is not an answer: skipping a health check has to be said out loud
    let health = await ask(`${name}: health URL to check after deploy (or "none")`, env[`HEALTH_URL_${key}`] || (old && (old.health || 'none')));
    if (!health) return { error: `${name}: give a health URL or "none"${flags.yes ? ` (set HEALTH_URL_${key})` : ''}` };
    if (health.toLowerCase() === 'none') health = '';
    let app;
    try {
      [app] = parseApps({ DOKPLOY_APPS: JSON.stringify([{ name, id: 'pending', dir: dir || '.', health }]) });
    } catch (e) {
      return { error: e.message };
    }
    const spelled = onDisk(cwd, app.dir);
    if (!spelled) return { error: `${name}: folder "${dir}" does not exist in this repo` };
    apps.push({ ...app, id: '', dir: spelled });
  }
  return { apps };
}

export default async function init({ flags, cwd, env, io, deps = {} }) {
  const gh = deps.gh ?? createGh();
  let repo = null;
  try {
    if (flags['skip-github']) {
      // assertReady does the repo-root check when GitHub is involved; without it we still must not write into a subfolder
      const problem = repoRootProblem(cwd, deps.exec);
      if (problem) throw new Error(problem);
    } else {
      ({ repo } = gh.assertReady(cwd));
    }
  } catch (e) {
    io.err(`${e.message}\n`);
    return 1;
  }

  // init without --force only adds missing files, which would leave old and new files mixed
  const versionFile = join(cwd, '.dokstage/VERSION');
  const installed = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : CLI_VERSION;
  const newer = compareVersions(installed, CLI_VERSION) > 0;
  if (installed !== CLI_VERSION && (!flags.force || newer)) {
    const how = newer ? `Update the CLI (npx dokstage@latest init)${flags.force ? ', or run `dokstage upgrade --force` to downgrade first' : ''}` : 'Run `dokstage upgrade` first, then init again';
    io.err(`The files here come from dokstage ${installed}, but this CLI is ${CLI_VERSION}. ${how}.\n`);
    return 1;
  }

  // On a re-run, offer the values already saved in GitHub instead of silently resetting them to the defaults.
  const read = repo && gh.variableValues ? gh.variableValues(repo) : {};
  if (read === null) {
    const what = 'Could not read the variables already saved in GitHub';
    // with --yes nobody sees the defaults before they overwrite a working setup (no local file can tell a first run apart)
    if (flags.yes) {
      io.err(`${what}, so --yes could reset your saved settings (such as STAGING_BRANCH, STAGING_RUNNER and the application list) to their defaults. Check that \`gh api repos/${repo}/actions/variables\` works (it needs admin access to the repository), or run \`dokstage init\` without --yes.\n`);
      return 1;
    }
    io.err(`WARNING: ${what}; the defaults are offered instead of your saved values.\n`);
  }
  const existing = read ?? {};
  const saved = savedApps(existing.DOKPLOY_APPS);
  const current = saved.length ? { ...existing, DOKPLOY_APP: joinNames(saved.map((a) => a.name)) } : existing;
  const several = (v) => appNames(v).length > 1;
  // interactive: an org-level STAGING_BRANCH/STAGING_RUNNER is the default to offer, so Enter keeps what the org uses
  const orgValue = (k) => {
    if (!repo || !(k in DEFAULTS) || !gh.getVariable) return undefined;
    try {
      return gh.getVariable(repo, k) || undefined;
    } catch {
      return undefined; // not set anywhere, or unreadable
    }
  };
  const values = {};
  if (flags.yes) {
    const missing = REQUIRED.filter((k) => !env[k] && !current[k] && !(k === 'HEALTH_URL' && several(env.DOKPLOY_APP || current.DOKPLOY_APP)));
    if (missing.length) {
      io.err(`--yes needs these environment variables: ${missing.join(', ')}\n`);
      return 1;
    }
    for (const k of Object.keys(QUESTIONS)) values[k] = String(env[k] || current[k] || DEFAULTS[k] || '').trim();
  } else {
    if (!io.prompt) {
      io.err('Interactive input is not available; use --yes with environment variables\n');
      return 1;
    }
    for (const [k, [q, opts = {}]] of Object.entries(QUESTIONS)) {
      if (k === 'HEALTH_URL' && several(values.DOKPLOY_APP)) continue; // asked per app below
      values[k] = String((await io.prompt(q, { ...opts, default: env[k] ?? current[k] ?? orgValue(k) ?? opts.default })) || '').trim();
      if (!values[k] && !opts.optional) {
        io.err(`${k} is required\n`);
        return 1;
      }
    }
  }

  const names = appNames(values.DOKPLOY_APP);
  if (!names.length) {
    io.err('DOKPLOY_APP is required\n');
    return 1;
  }
  const multi = names.length > 1;
  // a single app whose name has a comma was never escaped before, so say how, wherever the split goes wrong
  const commaHint = multi ? `\nIf "${values.DOKPLOY_APP}" is one application whose name has a comma, write it as "${joinNames([values.DOKPLOY_APP.replaceAll('\\,', ',')])}".` : '';
  let apps = [];
  if (multi) {
    const collected = await collectApps({ names, saved, flags, cwd, env, io });
    if (collected.error) {
      io.err(`${collected.error}${commaHint}\n`);
      return 1;
    }
    apps = collected.apps;
    delete values.HEALTH_URL;
    // an older workflow never passes the list on, so it would keep deploying the one saved application
    const workflow = join(cwd, '.github/workflows/dokstage-staging.yml');
    if (!flags.force && existsSync(workflow) && !readFileSync(workflow, 'utf8').includes('DOKPLOY_APPS')) {
      io.err('The installed pipeline is older and cannot deploy several applications. Run `dokstage upgrade`, then run init again.\n');
      return 1;
    }
  } else [values.DOKPLOY_APP] = names;

  const mail = await collectMail({ flags, env, io, saved: existing.MAIL_PROVIDER });
  if (mail.error) {
    io.err(`${mail.error}\n`);
    return 1;
  }
  if (mail.warn) io.err(`${mail.warn}\n`);
  Object.assign(values, mail.values);
  const removeSecrets = mail.remove;
  const mailKeys = Object.keys(mail.values);
  const secretKeys = [...SECRETS, ...mailKeys.filter((k) => !MAIL_VARIABLES.includes(k))];
  // a repo-level variable wins over an org-level one in Actions, so a plain default must not hide the org's value;
  // only with --yes: interactively the user saw and accepted (or typed) the value, which then must be written
  let orgKept = repo && flags.yes ? Object.keys(DEFAULTS).filter((k) => values[k] === DEFAULTS[k] && existing[k] === undefined && !env[k]) : [];
  if (orgKept.length) {
    let listed = [];
    try {
      listed = gh.listVariables?.(repo) ?? [];
    } catch {
      // unreadable: write the defaults as before
    }
    orgKept = orgKept.filter((k) => listed.includes(k));
  }
  for (const k of orgKept) io.out(`keeping the org-level ${k} (not set on the repo; to set it here, give ${k}=<value> in front of the command)\n`);
  const variableKeys = [...VARIABLES.filter((k) => !(multi && k === 'HEALTH_URL') && !orgKept.includes(k)), ...mailKeys.filter((k) => MAIL_VARIABLES.includes(k))];

  for (const k of multi ? ['DOKPLOY_URL'] : ['DOKPLOY_URL', 'HEALTH_URL']) {
    if (!isHttpUrl(values[k])) {
      io.err(`${k} must be a full URL starting with http:// or https:// (got "${values[k]}")\n`);
      return 1;
    }
  }
  if (/^http:\/\//i.test(values.DOKPLOY_URL)) io.err('WARNING: DOKPLOY_URL uses http://, so the Dokploy API key is sent in clear text (not encrypted) on every deploy. Use https:// if your Dokploy supports it.\n');

  const label = values.STAGING_RUNNER;
  if (repo && !isGithubHostedLabel(label) && !flags['skip-runner-check']) {
    let runners = null;
    try {
      runners = gh.listRunners(repo);
    } catch {
      // listing runners needs admin access; without it we cannot check, so do not block, but say so
      io.err(`WARNING: could not verify the runner label "${label}" (listing this repo's runners failed). The job waits forever if no runner has this label.\n`);
    }
    const found = runners?.some((r) => r.labels.some((l) => l.toLowerCase() === label.toLowerCase()));
    if (runners && !found && runners.partial) {
      io.err(`WARNING: no runner I can list has the label "${label}", and org-level runners could not be read, so I could not fully verify it. The job waits forever if no runner has this label.\n`);
    } else if (runners && !found) {
      const labels = [...new Set(runners.flatMap((r) => r.labels))];
      const named = runners.find((r) => r.name.toLowerCase() === label.toLowerCase());
      io.err(`Runner label "${label}" matches no runner in ${repo}, so the pipeline would wait forever.
${named ? `"${label}" is the NAME of a runner, and a runner name is not a label.` : 'A runner name is not a label.'}
Labels available: ${labels.length ? labels.join(', ') : '(no runners registered)'}
Use one of those, or add your label to the runner:
  gh api -X POST repos/${repo}/actions/runners/${named?.id ?? runners[0]?.id ?? '<runner-id>'}/labels -f 'labels[]=${label}'
Not registered yet? Re-run with --skip-runner-check.
`);
      return 1;
    }
  }

  const broken = findBrokenGitlinks(cwd, deps.exec);
  if (broken.failed) io.err('WARNING: could not check for nested git repositories (git ls-files failed)\n');
  if (broken.length) io.err(`WARNING: ${broken.join(', ')} is a gitlink with no .gitmodules entry; actions/checkout will fail on it. Fix: ${gitlinkFix(broken)} (and add it to .gitignore)\n`);

  const files = buildBundle().concat({ dest: '.dokstage/steps/.gitkeep', content: '' });
  if (flags['dry-run']) {
    io.out('dry run: nothing written or set\nfiles:\n');
    for (const f of files) io.out(`  ${f.dest}\n`);
    const secretNames = [...(multi ? [] : ['DOKPLOY_APPLICATION_ID']), ...secretKeys.filter((k) => values[k])];
    const variableNames = [...(multi ? ['DOKPLOY_APPS'] : []), ...variableKeys.filter((k) => values[k] || VARIABLES.includes(k))];
    io.out(`secrets: ${secretNames.join(', ')}\nvariables: ${variableNames.join(', ')}\n`);
    if (removeSecrets.length) io.out(`removes: ${removeSecrets.join(', ')} (left over from another email setup)\n`);
    const dropped = multi ? 'DOKPLOY_APPLICATION_ID, HEALTH_URL' : existing.DOKPLOY_APPS !== undefined ? 'DOKPLOY_APPS' : '';
    if (dropped) io.out(`removes: ${dropped} (the ${multi ? 'one-application' : 'several-applications'} setup)\n`);
    return 0;
  }

  // Resolve every application before writing anything.
  const ids = [];
  try {
    const client = (deps.createClient ?? defaultCreateClient)({ baseUrl: values.DOKPLOY_URL, apiKey: values.DOKPLOY_API_KEY });
    let environment = env.DOKPLOY_ENVIRONMENT || undefined;
    let asked = false;
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      let id;
      try {
        id = await client.getApplicationId(values.DOKPLOY_PROJECT, name, environment);
      } catch (e) {
        // the same app name in several environments (production/staging): never guess which one to deploy
        if (!/more than one environment/.test(e.message) || asked) throw e;
        if (flags.yes || !io.prompt) {
          io.err(`${e.message}\nSet DOKPLOY_ENVIRONMENT to the environment you want to deploy to.\n`);
          return 1;
        }
        environment = await io.prompt(`${e.message}. Environment`, {});
        if (!environment) {
          io.err('No environment given. Set DOKPLOY_ENVIRONMENT to the environment you want to deploy to.\n');
          return 1;
        }
        asked = true;
        ids.length = 0; // apps already found must be looked up again, in this environment
        i = -1;
        continue;
      }
      if (!id) {
        io.err(`Dokploy application not found: ${values.DOKPLOY_PROJECT}/${name}${environment ? ` in environment ${environment}` : ''}. List them with: dokstage dokploy apps${commaHint}\n`);
        return 1;
      }
      ids.push(id);
    }
    // names that are unique across the project resolve without a question, so check they belong together
    if (multi && !environment) {
      const all = await client.listApps();
      const where = ids.map((id) => all.find((a) => a.applicationId === id)?.environment);
      if (new Set(where).size > 1) {
        io.err(`These applications are in different Dokploy environments (${names.map((n, i) => `${n}: ${where[i]}`).join(', ')}); all of them must come from one. Check the names, or set DOKPLOY_ENVIRONMENT.\n`);
        return 1;
      }
    }
  } catch (e) {
    io.err(`Dokploy lookup failed: ${e.message}\n`);
    return 1;
  }
  const appList = multi ? JSON.stringify(apps.map((app, i) => ({ ...app, id: ids[i] }))) : '';

  let written;
  let skipped;
  try {
    ({ written, skipped } = installFiles({ targetDir: cwd, files, force: !!flags.force }));
  } catch (e) {
    io.err(`${e.message}\n`);
    return 1;
  }
  for (const f of written) io.out(`wrote ${f}\n`);
  for (const f of skipped) io.out(`skipped ${f} (exists; use --force to overwrite)\n`);

  if (repo) {
    try {
      if (!multi) gh.setSecret(repo, 'DOKPLOY_APPLICATION_ID', ids[0]);
      for (const k of secretKeys) if (values[k]) gh.setSecret(repo, k, values[k]);
      for (const k of removeSecrets) gh.deleteSecret(repo, k);
      for (const k of variableKeys) if (values[k]) gh.setVariable(repo, k, values[k]);
      // drop what the other mode saved: a left-over list would override the single app
      if (multi) {
        gh.setVariable(repo, 'DOKPLOY_APPS', appList);
        gh.deleteSecret(repo, 'DOKPLOY_APPLICATION_ID');
        gh.deleteVariable(repo, 'HEALTH_URL');
      } else gh.deleteVariable(repo, 'DOKPLOY_APPS');
      io.out(`set GitHub secrets and variables on ${repo}\n`);
    } catch (e) {
      io.err(`${e.message}\nThe files above were already written and some GitHub settings may be set. Fix the problem and re-run \`dokstage init\`; it is safe to repeat (existing files are skipped, settings are overwritten).\n`);
      return 1;
    }
  }

  if (flags['skip-github']) io.out('NOTE: --skip-github was used, so NO GitHub secrets or variables were set (they are NOT set yet). Add them under Settings -> Secrets and variables -> Actions, or run `dokstage init` again without the flag.\n');
  if (flags['skip-github'] && multi) io.out(`Set the variable DOKPLOY_APPS to:\n${appList}\n`);
  if (flags['skip-github'] && !multi) io.out(`Set the secret DOKPLOY_APPLICATION_ID to: ${ids[0]}\n`);
  io.out(`
next steps:
  1. self-hosted runner? follow Docs/RUNNER.md and set the STAGING_RUNNER variable to its label
  2. add checks as you need them: dokstage add test   (also: migrate, seed, e2e, smoke)
  3. review and commit .github/workflows/dokstage-staging.yml and .dokstage/, then push to ${orgKept.includes('STAGING_BRANCH') ? 'the branch in the org-level STAGING_BRANCH' : values.STAGING_BRANCH}
  4. verify any time with: dokstage doctor
`);
  return 0;
}
