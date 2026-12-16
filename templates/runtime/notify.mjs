#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stateDir } from './state-dir.mjs';
import { sendSmtp, addressOf } from './smtp.mjs';
import { readResults } from './apps.mjs';
import { readStages } from './stage.mjs';
import { loadSteps, pipelinePlan } from './steps.mjs';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const tokens = (raw) => String(raw || '').split(/[,;\s]+/).map((e) => e.trim().replace(/^[\["']+|[\]"']+$/g, '')).filter(Boolean);

export function parseRecipients(raw) {
  return tokens(raw).filter((e) => e.includes('@'));
}

// Valid addresses and the ones to ignore (a typo must not stop everybody else from getting the report).
export function splitRecipients(raw) {
  const good = [];
  const bad = [];
  for (const a of tokens(raw)) {
    try { addressOf(a); good.push(a); } catch { bad.push(a); }
  }
  return { good, bad };
}

const STATES = {
  success: { tag: '✅ [PASSED]', word: 'Passed', mark: '✓', accent: '#1a7f37', tint: '#dafbe1' },
  failure: { tag: '🚨 [FAILED]', word: 'Failed', mark: '✕', accent: '#cf222e', tint: '#ffebe9' },
  cancelled: { tag: '⚠️ [CANCELLED]', word: 'Cancelled', mark: '!', accent: '#9a6700', tint: '#fff8c5' },
};
const stripAnsi = (s) => String(s).replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace";

// Scanners and linters quote the source they flag, which can be a hardcoded secret: leave those lines out of the email.
export function withoutSource(log) {
  const out = [];
  let quoting = false; // Semgrep wraps a long source line onto unmarked, deeply indented lines
  for (const line of stripAnsi(log).split('\n')) {
    const quoted = line.includes('┆') || /^\s*>?\s*\d+\s*[|│┌└[]/.test(line) || (quoting && /^\s{12,}\S/.test(line));
    if (!quoted) out.push(line);
    else if (!quoting) out.push('[source lines not emailed]');
    quoting = quoted;
  }
  return out.join('\n');
}

export function buildEmail({ status, failedStep, during = true, repo, branch, sha, runUrl, commitMsg, author, logTail, logAttached, apps = [], stages = [] }) {
  const key = String(status).toLowerCase();
  const st = STATES[key] ?? STATES.failure;
  const ok = st === STATES.success;
  const stopped = st === STATES.cancelled;
  const short = String(sha).slice(0, 7);
  const subject = `${st.tag} CI/CD: ${repo} (${branch} - ${short})`;
  const failures = stages.filter((s) => s.status === 'failed').length;
  const several = failures > 1 ? `${failures} stages failed` : '';
  const headline = ok ? 'Staging deployed successfully'
    : stopped ? 'The staging pipeline was cancelled or timed out'
      : several ? `The staging pipeline failed: ${several}` : failedStep ? `The staging pipeline failed at ${failedStep}`
        : stages.length ? 'The staging pipeline failed outside the Dokstage stages' : 'The staging pipeline failed before the first Dokstage stage';
  const why = !ok && !failedStep ? `${stopped ? `The job was cancelled or timed out ${stages.length ? 'between stages' : 'before any stage ran'}.` : stages.length ? 'No stage reported a failure: something around them did.' : 'Checkout, Node setup, or the job itself failed before any stage ran.'} Open the run for details.` : '';
  const log = !ok ? stripAnsi(logTail || '').replace(/\s+$/, '') : '';
  const logLines = log ? log.split('\n').length : 0;
  const preview = `${ok ? 'Deployed' : stopped ? 'Cancelled' : several ? several : failedStep ? `Failed at ${failedStep}` : 'Failed'} · ${repo} · ${branch} · ${short}`;
  const repoUrl = `https://github.com/${repo}`;
  const commitUrl = `${repoUrl}/commit/${sha}`;

  const row = (k, v) => `<tr><td class="k rowb" style="padding:10px 0;width:104px;font:600 13px/1.4 ${FONT};color:#6b7280;border-bottom:1px solid #e5e7eb;vertical-align:top">${k}</td><td class="v rowb tx" style="padding:10px 0;font:14px/1.5 ${FONT};color:#1f2328;border-bottom:1px solid #e5e7eb;vertical-align:top">${v}</td></tr>`;
  const code = (s) => `<span style="font-family:${MONO};font-size:13px">${esc(s)}</span>`;
  const link = (u, s) => `<a href="${esc(u)}" style="color:#0969da;text-decoration:none">${s}</a>`;
  const appLines = apps.map((a) => `${a.name}: ${a.deploy}${a.health ? `, ${a.health}` : ''}`);
  const rows = [
    row('Repository', link(repoUrl, esc(repo))),
    row('Branch', code(branch)),
    row('Commit', `${link(commitUrl, code(short))}${commitMsg ? ` &nbsp;${esc(commitMsg)}` : ''}`),
    author ? row('Author', esc(author)) : '',
    appLines.length ? row('Apps', appLines.map(esc).join('<br>')) : '',
  ].join('');
  const MARKS = { passed: ['✓', '#1a7f37', ''], failed: ['✕', '#cf222e', ''], cancelled: ['!', '#9a6700', ' (cancelled)'], 'not run': ['–', '#6b7280', ' (not run)'] };
  const stageLines = stages.map((s) => `${MARKS[s.status][0]} ${s.name}${MARKS[s.status][2]}`);
  const stageBlock = stages.length ? `<tr><td class="pad" style="padding:20px 32px 0"><div class="mu" style="font:600 13px/1.4 ${FONT};color:#6b7280;margin-bottom:6px">Stages and steps</div>${stages.map((s) => `<div class="tx" style="font:14px/1.8 ${FONT};color:#1f2328"><span style="display:inline-block;width:20px;font-weight:700;color:${MARKS[s.status][1]}">${MARKS[s.status][0]}</span>${esc(s.name)}<span class="mu" style="color:#6b7280">${MARKS[s.status][2]}</span></div>`).join('')}</td></tr>` : '';
  const callout = ok ? '' : `<tr><td class="pad" style="padding:8px 32px 0"><div style="border-left:4px solid ${st.accent};background:${st.tint};border-radius:6px;padding:12px 16px;font:14px/1.5 ${FONT};color:#1f2328" class="callout">${failedStep ? `<strong>${stopped && during ? 'Stopped during' : several ? 'Failed stages' : 'Failed stage'}:</strong> ${esc(failedStep)}` : esc(why)}</div></td></tr>`;
  const logBlock = log ? `<tr><td class="pad" style="padding:20px 32px 0"><div class="mu" style="font:600 13px/1.4 ${FONT};color:#6b7280;margin-bottom:8px">Last ${logLines} line${logLines === 1 ? '' : 's'} of output${logAttached ? ' · the full log is attached as stage.log' : ''}</div><pre class="code" style="margin:0;background:#0d1117;color:#e6edf3;padding:14px 16px;border-radius:8px;font:12px/1.55 ${MONO};white-space:pre-wrap;word-break:break-word">${esc(log)}</pre></td></tr>` : '';
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(subject)}</title>
<style>
@media (prefers-color-scheme: dark){.bg{background:#0d1117!important}.card{background:#161b22!important;border-color:#30363d!important}.tx{color:#e6edf3!important}.mu{color:#8b949e!important}.rowb{border-color:#30363d!important}.code{background:#010409!important;border:1px solid #30363d}.callout{color:#1f2328!important}a{color:#58a6ff!important}.btn a{color:#ffffff!important}}
@media (max-width: 620px){.wrap{width:100%!important}.pad{padding-left:20px!important;padding-right:20px!important}.k{display:block!important;width:auto!important;padding-bottom:0!important;border-bottom:0!important}.v{display:block!important;padding-top:2px!important}}
</style></head>
<body class="bg" style="margin:0;padding:0;background:#f3f4f6">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;font-size:1px;line-height:1px">${esc(preview)}${'&nbsp;&zwnj;'.repeat(40)}</div>
<table role="presentation" class="bg" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" class="wrap" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%">
<tr><td class="mu" style="padding:0 4px 12px;font:600 13px ${FONT};color:#6b7280">Dokstage &middot; staging pipeline</td></tr>
<tr><td class="card" style="background:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td style="background:${st.accent};height:6px;font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td class="pad" style="padding:28px 32px 8px"><span style="display:inline-block;background:${st.tint};color:${st.accent};font:700 12px/1 ${FONT};letter-spacing:.06em;text-transform:uppercase;padding:6px 10px;border-radius:999px">${st.mark} ${st.word}</span>
<h1 class="tx" style="margin:14px 0 6px;font:700 22px/1.3 ${FONT};color:#1f2328">${esc(headline)}</h1>
<p class="mu" style="margin:0;font:14px/1.5 ${FONT};color:#6b7280">${esc(repo)} &middot; ${esc(branch)}</p></td></tr>
${callout}
<tr><td class="pad" style="padding:16px 32px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table></td></tr>
${stageBlock}
${logBlock}
<tr><td class="pad btn" align="center" style="padding:28px 32px 32px"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td bgcolor="#0969da" style="background:#0969da;border-radius:8px"><a href="${esc(runUrl)}" style="display:inline-block;padding:12px 22px;font:600 14px ${FONT};color:#ffffff;text-decoration:none">View the workflow run</a></td></tr></table></td></tr>
</table></td></tr>
<tr><td class="mu" align="center" style="padding:16px 8px 0;font:12px/1.6 ${FONT};color:#6b7280">Sent by <a href="https://github.com/NetPyTech/dokstage" style="color:#6b7280;text-decoration:underline">Dokstage</a>, open-source staging CI/CD for Dokploy.<br>To stop these emails, set the <code>MAIL_PROVIDER</code> variable to <code>none</code>.</td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    `${st.tag.replace(/^\S+\s/, '')} ${headline}`, '',
    `Repository: ${repo}`, `Branch: ${branch}`, `Commit: ${short}${commitMsg ? ` ${commitMsg}` : ''}`, ...(author ? [`Author: ${author}`] : []),
    ...(appLines.length ? ['', 'Apps:', ...appLines] : []),
    ...(stageLines.length ? ['', 'Stages and steps:', ...stageLines] : []),
    ...(failedStep && !ok ? ['', `${stopped && during ? 'Stopped during' : several ? 'Failed stages' : 'Failed stage'}: ${failedStep}`] : why ? ['', why] : []),
    ...(log ? ['', `Last ${logLines} line${logLines === 1 ? '' : 's'} of output${logAttached ? ' (the full log is attached as stage.log)' : ''}:`, log] : []),
    '', `View the workflow run: ${runUrl}`, `Commit: ${commitUrl}`, '', '-- ', 'Sent by Dokstage (https://github.com/NetPyTech/dokstage).', 'To stop these emails, set the MAIL_PROVIDER variable to none.',
  ].join('\n');
  return { subject, html, text };
}

export async function sendEmail({ apiKey, from, to, subject, html, text, attachments, fetchImpl = fetch, requestTimeoutMs = 15_000 }) {
  const signal = AbortSignal.timeout(requestTimeoutMs);
  let res;
  let reply;
  try {
    res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'User-Agent': 'dokstage' },
      body: JSON.stringify({ from, to, subject, html, ...(text ? { text } : {}), ...(attachments ? { attachments } : {}) }),
      signal,
    });
    reply = await res.text();
  } catch (e) {
    if (signal.aborted) throw new Error(`Resend request timed out after ${requestTimeoutMs}ms`);
    throw e;
  }
  if (!res.ok) throw new Error(`Resend returned HTTP ${res.status}: ${reply}`);
}

const PROVIDERS = ['resend', 'gmail', 'smtp'];

// Works out where the report goes. Returns { skip } (email is off), { problem } (a provider is chosen but a setting is wrong) or the settings.
// Old setups that only have RESEND_API_KEY (and the RESEND_* addresses) keep working.
export function resolveMail(env) {
  const chosen = String(env.MAIL_PROVIDER || '').trim().toLowerCase();
  const provider = chosen || (env.RESEND_API_KEY ? 'resend' : 'none');
  if (provider === 'none') return { skip: 'Email notifications are off (set MAIL_PROVIDER to resend, gmail or smtp to turn them on); skipping' };
  if (!PROVIDERS.includes(provider)) return { problem: `MAIL_PROVIDER is "${chosen}" but must be resend, gmail, smtp or none; skipping email notification` };
  const user = String(env.SMTP_USER || '').trim();
  const old = provider === 'resend'; // the RESEND_* address names are only a fallback for Resend: a stale value must not leak into another service
  const from = String(env.MAIL_FROM || (old && env.RESEND_FROM_EMAIL) || (provider === 'gmail' ? user : '')).trim();
  const { good: to, bad: ignored } = splitRecipients(env.MAIL_TO || (old ? env.RESEND_TO_EMAILS : ''));
  const password = provider === 'gmail' ? String(env.SMTP_PASSWORD || '').replace(/\s+/g, '') : String(env.SMTP_PASSWORD || '');
  const host = provider === 'gmail' ? 'smtp.gmail.com' : String(env.SMTP_HOST || '').trim();
  const port = provider === 'gmail' ? 465 : Number(String(env.SMTP_PORT || '587').trim());
  const missing = provider === 'resend' ? [!env.RESEND_API_KEY && 'RESEND_API_KEY']
    : provider === 'gmail' ? [!user && 'SMTP_USER', !password && 'SMTP_PASSWORD']
      : [!host && 'SMTP_HOST', user && !password && 'SMTP_PASSWORD'];
  const lacking = [...missing, !from && 'MAIL_FROM', !to.length && 'MAIL_TO (no valid address)', provider === 'smtp' && !(Number.isInteger(port) && port > 0 && port < 65536) && 'SMTP_PORT (a number such as 587)'].filter(Boolean);
  if (lacking.length) return { problem: `MAIL_PROVIDER=${provider} needs ${lacking.join(', ')}; skipping email notification` };
  return { provider, from, to, ignored, smtp: { host, port, user, password } };
}

export async function runNotify(env, { fetchImpl = fetch, log = console.log, requestTimeoutMs, smtp = sendSmtp, stepsDir } = {}) {
  const mail = resolveMail(env);
  if (mail.skip) return (log(mail.skip), 0);
  if (mail.problem) return (log(`::warning::${mail.problem}`), 0);
  if (mail.ignored.length) log(`::warning::Ignoring ${mail.ignored.length} invalid entr${mail.ignored.length === 1 ? 'y' : 'ies'} in MAIL_TO`); // not their text: MAIL_TO is a secret and GitHub masks only all of it
  const dir = stateDir(env);
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');
  const status = env.JOB_STATUS || 'failure';
  const [running, runningId = running] = read('running-stage.txt').trim().split('\n');
  const records = readStages(dir);
  const failures = records.filter((r) => r.status === 'failed');
  // a stage stopped by a cancel or timeout: its output shows what it was doing, so it is emailed like a failure
  const logged = records.filter((r) => r.status === 'failed' || r.status === 'cancelled');
  const interrupted = running ? `${running} (the job was cancelled or timed out while this stage was running)` : '';
  // for a cancelled run, what was running matters most; earlier failures are marked in the stage list
  const failedStep = (status.toLowerCase() === 'cancelled' && interrupted) || failures.map((r) => r.name).join(', ') || interrupted;
  const tail = (log, n) => log.replace(/\s+$/, '').split('\n').slice(-n).join('\n');
  // once a secret is known to be in the code, any other tool's output might repeat it
  const scans = failures.filter((r) => r.name.startsWith('Secrets scan ('));
  const shown = (scans.length ? scans : logged).map((r) => ({ name: r.name, log: withoutSource(r.log) }));
  const omitted = shown.length < logged.length ? '\n\n[other output is not emailed because a secrets scan failed; open the run]' : '';
  const logTail = (shown.length === 1 ? tail(shown[0].log, 60) : shown.map((r) => `== ${r.name} ==\n${tail(r.log, 40)}`).join('\n\n')) + omitted;
  // each failure gets its share of the attachment, so one noisy stage cannot push out the others
  const share = Math.floor(5_000_000 / (shown.length || 1));
  const fullLog = shown.map((r) => (r.log.length > share ? `== ${r.name}: earlier output cut ==\n${r.log.slice(-share)}` : r.log)).join('\n') + omitted;
  // list every planned stage and step; nothing is listed when the job died before the first one
  let steps = [];
  try {
    steps = loadSteps(stepsDir ?? join(env.GITHUB_WORKSPACE || '.', '.dokstage/steps'));
  } catch {
    // a broken step file is already reported by the config check
  }
  const stages = records.length || running ? pipelinePlan(steps).map((p) => ({ name: p.name, status: runningId === p.id ? 'cancelled' : records.find((r) => r.id === p.id)?.status ?? 'not run' })) : [];
  const repo = env.GITHUB_REPOSITORY || 'unknown/repo';
  const failed = status.toLowerCase() !== 'success';
  const attachments = failed && fullLog ? [{ filename: 'stage.log', content: Buffer.from(fullLog).toString('base64') }] : undefined;
  const { subject, html, text } = buildEmail({
    status, failedStep, during: !!interrupted, repo, branch: env.GITHUB_REF_NAME || '', sha: env.GITHUB_SHA || '',
    runUrl: `https://github.com/${repo}/actions/runs/${env.GITHUB_RUN_ID || ''}`,
    commitMsg: (env.COMMIT_MESSAGE || '').split('\n')[0], author: env.COMMIT_AUTHOR || '', logTail, logAttached: !!attachments, apps: readResults(dir), stages,
  });
  try {
    if (mail.provider === 'resend') await sendEmail({ apiKey: env.RESEND_API_KEY, from: mail.from, to: mail.to, subject, html, text, attachments, fetchImpl, requestTimeoutMs });
    else await smtp({ ...mail.smtp, from: mail.from, to: mail.to, subject, html, text, attachments, timeoutMs: requestTimeoutMs });
    log(`Email sent to ${mail.to.length} recipient(s) through ${mail.provider}`);
    return 0;
  } catch (e) {
    // A notification outage must not turn a good deploy red. Servers echo a refused address in their reply, and
    // GitHub masks only the whole MAIL_TO / MAIL_FROM secret, so each address is hidden here: the bare address too
    // ("Name <a@x>" in the secret), in any case (servers may lowercase it), longest first (a@x inside ba@x).
    const hide = (list, label) => list.flatMap((a) => { try { return [[a, label], [addressOf(a), label]]; } catch { return [[a, label]]; } });
    const why = [...hide([mail.from], '<sender>'), ...hide(mail.to, '<recipient>')].filter(([a]) => a).sort(([a], [b]) => b.length - a.length)
      .reduce((t, [a, label]) => t.replace(new RegExp(a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), label), String(e.message));
    log(`::warning::Failed to send email: ${why}`);
    return 0;
  }
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // the step files the job ran: the copy next to this script, not the workspace a dependency install may have changed
  process.exit(await runNotify(process.env, { stepsDir: join(dirname(fileURLToPath(import.meta.url)), 'steps') }));
}
