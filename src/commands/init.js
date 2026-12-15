import { createClient as defaultCreateClient } from '../../templates/runtime/dokploy.mjs';
import { isHttpUrl } from '../../templates/runtime/config-check.mjs';
import { splitRecipients } from '../../templates/runtime/notify.mjs';
import { addressOf } from '../../templates/runtime/smtp.mjs';
import { createGh, isGithubHostedLabel } from '../lib/github.js';
import { buildBundle, installFiles } from '../lib/templates.js';
import { findBrokenGitlinks, gitlinkFix, repoRootProblem } from '../lib/git.js';

const REQUIRED = ['DOKPLOY_URL', 'DOKPLOY_API_KEY', 'DOKPLOY_PROJECT', 'DOKPLOY_APP', 'HEALTH_URL'];
const QUESTIONS = {
  DOKPLOY_URL: ['Dokploy URL (e.g. https://dokploy.example.com)'],
  DOKPLOY_API_KEY: ['Dokploy API key (Settings > Profile > API/CLI)', { secret: true }],
  DOKPLOY_PROJECT: ['Dokploy project name'],
  DOKPLOY_APP: ['Dokploy application name'],
  HEALTH_URL: ['Staging health URL to probe after deploy'],
  STAGING_BRANCH: ['Staging branch', { default: 'staging' }],
  STAGING_RUNNER: ['Runner LABEL (ubuntu-latest, self-hosted, or a custom label; not the runner\'s name)', { default: 'ubuntu-latest' }],
  SCAN_MODE: ['Scan mode (warn or block)', { default: 'warn' }],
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
const DEFAULTS = { STAGING_BRANCH: 'staging', STAGING_RUNNER: 'ubuntu-latest', SCAN_MODE: 'warn' };
const SECRETS = ['DOKPLOY_URL', 'DOKPLOY_API_KEY'];
const VARIABLES = ['STAGING_BRANCH', 'STAGING_RUNNER', 'HEALTH_URL', 'SCAN_MODE'];

// Returns { provider, values, error }. provider '' means "leave the email settings alone".
async function collectMail({ flags, env, io }) {
  const guess = env.MAIL_PROVIDER ?? (env.RESEND_API_KEY ? 'resend' : undefined); // old setups only had RESEND_*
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

  // On a re-run, offer the values already saved in GitHub instead of silently resetting them to the defaults.
  const existing = repo && gh.variableValues ? gh.variableValues(repo) : {};
  const values = {};
  if (flags.yes) {
    const missing = REQUIRED.filter((k) => !env[k] && !existing[k]);
    if (missing.length) {
      io.err(`--yes needs these environment variables: ${missing.join(', ')}\n`);
      return 1;
    }
    for (const k of Object.keys(QUESTIONS)) values[k] = String(env[k] || existing[k] || DEFAULTS[k] || '').trim();
  } else {
    if (!io.prompt) {
      io.err('Interactive input is not available; use --yes with environment variables\n');
      return 1;
    }
    for (const [k, [q, opts = {}]] of Object.entries(QUESTIONS)) {
      values[k] = String((await io.prompt(q, { ...opts, default: env[k] ?? existing[k] ?? opts.default })) || '').trim();
      if (!values[k] && !opts.optional) {
        io.err(`${k} is required\n`);
        return 1;
      }
    }
  }

  const mail = await collectMail({ flags, env, io });
  if (mail.error) {
    io.err(`${mail.error}\n`);
    return 1;
  }
  if (mail.warn) io.err(`${mail.warn}\n`);
  Object.assign(values, mail.values);
  const removeSecrets = mail.remove;
  const mailKeys = Object.keys(mail.values);
  const secretKeys = [...SECRETS, ...mailKeys.filter((k) => !MAIL_VARIABLES.includes(k))];
  const variableKeys = [...VARIABLES, ...mailKeys.filter((k) => MAIL_VARIABLES.includes(k))];

  values.SCAN_MODE = String(values.SCAN_MODE ?? '').trim().toLowerCase() || 'warn';
  if (!['warn', 'block'].includes(values.SCAN_MODE)) {
    io.err(`SCAN_MODE must be "warn" or "block" (got "${values.SCAN_MODE}")\n`);
    return 1;
  }
  for (const k of ['DOKPLOY_URL', 'HEALTH_URL']) {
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
    io.out(`secrets: DOKPLOY_APPLICATION_ID, ${secretKeys.filter((k) => values[k]).join(', ')}\nvariables: ${variableKeys.filter((k) => values[k] || VARIABLES.includes(k)).join(', ')}\n`);
    if (removeSecrets.length) io.out(`removes: ${removeSecrets.join(', ')} (left over from another email setup)\n`);
    return 0;
  }

  let applicationId;
  try {
    const client = (deps.createClient ?? defaultCreateClient)({ baseUrl: values.DOKPLOY_URL, apiKey: values.DOKPLOY_API_KEY });
    let environment = env.DOKPLOY_ENVIRONMENT || undefined;
    try {
      applicationId = await client.getApplicationId(values.DOKPLOY_PROJECT, values.DOKPLOY_APP, environment);
    } catch (e) {
      // the same app name in several environments (production/staging): never guess which one to deploy
      if (!/more than one environment/.test(e.message)) throw e;
      if (flags.yes || !io.prompt) {
        io.err(`${e.message}\nSet DOKPLOY_ENVIRONMENT to the environment you want to deploy to.\n`);
        return 1;
      }
      environment = await io.prompt(`${e.message}. Environment`, {});
      applicationId = await client.getApplicationId(values.DOKPLOY_PROJECT, values.DOKPLOY_APP, environment);
    }
  } catch (e) {
    io.err(`Could not reach Dokploy: ${e.message}\n`);
    return 1;
  }
  if (!applicationId) {
    io.err(`Dokploy application not found: ${values.DOKPLOY_PROJECT}/${values.DOKPLOY_APP}. List them with: dokstage dokploy apps\n`);
    return 1;
  }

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
      gh.setSecret(repo, 'DOKPLOY_APPLICATION_ID', applicationId);
      for (const k of secretKeys) if (values[k]) gh.setSecret(repo, k, values[k]);
      for (const k of removeSecrets) gh.deleteSecret(repo, k);
      for (const k of variableKeys) if (values[k]) gh.setVariable(repo, k, values[k]);
      io.out(`set GitHub secrets and variables on ${repo}\n`);
    } catch (e) {
      io.err(`${e.message}\nThe files above were already written and some GitHub settings may be set. Fix the problem and re-run \`dokstage init\`; it is safe to repeat (existing files are skipped, settings are overwritten).\n`);
      return 1;
    }
  }

  if (flags['skip-github']) io.out('NOTE: --skip-github was used, so NO GitHub secrets or variables were set (they are NOT set yet). Add them under Settings -> Secrets and variables -> Actions, or run `dokstage init` again without the flag.\n');
  io.out(`
next steps:
  1. self-hosted runner? follow Docs/RUNNER.md and set the STAGING_RUNNER variable to its label
  2. add checks as you need them: dokstage add test   (also: migrate, seed, e2e, smoke)
  3. review and commit .github/workflows/dokstage-staging.yml and .dokstage/, then push to ${values.STAGING_BRANCH}
  4. verify any time with: dokstage doctor
`);
  return 0;
}
