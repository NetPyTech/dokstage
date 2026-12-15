#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stateDir } from './state-dir.mjs';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function parseRecipients(raw) {
  return String(raw || '').split(/[,;\s]+/).map((e) => e.trim().replace(/^[\["']+|[\]"']+$/g, '')).filter((e) => e.includes('@'));
}

export function buildEmail({ status, failedStep, repo, branch, sha, runUrl, commitMsg, author, logTail }) {
  const ok = String(status).toLowerCase() === 'success';
  const short = String(sha).slice(0, 7);
  const subject = `${ok ? '✅ [PASSED]' : '🚨 [FAILED]'} CI/CD: ${repo} (${branch} - ${short})`;
  const title = ok
    ? 'Staging pipeline succeeded and deployed'
    : failedStep ? `Staging pipeline failed at ${esc(failedStep)}` : 'Staging pipeline failed before the first dokstage stage (checkout, Node setup, or the job itself)';
  const row = (k, v) => `<tr><td style="padding:6px 10px;font-weight:600;color:#57606a">${k}</td><td style="padding:6px 10px">${v}</td></tr>`;
  const html = `<!DOCTYPE html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f8fa;padding:20px">
<div style="max-width:650px;margin:0 auto;background:#fff;border:1px solid #d0d7de;border-radius:8px;overflow:hidden">
<div style="padding:18px 24px;color:#fff;background:${ok ? '#1a7f37' : '#cf222e'}"><h1 style="margin:0;font-size:18px">${title}</h1></div>
<div style="padding:24px"><table style="width:100%;border-collapse:collapse;font-size:14px">
${row('Repository', `<code>${esc(repo)}</code>`)}${row('Branch', `<code>${esc(branch)}</code>`)}${row('Commit', `<a href="https://github.com/${esc(repo)}/commit/${esc(sha)}">${esc(short)}</a> ${esc(commitMsg || '')}`)}${row('Author', esc(author || ''))}</table>
${!ok && logTail ? `<h3 style="font-size:14px">Output (${esc(failedStep || '')})</h3><pre style="background:#0d1117;color:#f0f6fc;padding:14px;border-radius:6px;white-space:pre-wrap;font-size:12px">${esc(logTail)}</pre>` : ''}
<p style="text-align:center"><a href="${esc(runUrl)}" style="background:#0969da;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">View workflow run</a></p>
</div></div></body></html>`;
  return { subject, html };
}

export async function sendEmail({ apiKey, from, to, subject, html, attachments, fetchImpl = fetch, requestTimeoutMs = 15_000 }) {
  const signal = AbortSignal.timeout(requestTimeoutMs);
  let res;
  let text;
  try {
    res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'User-Agent': 'dokstage' },
      body: JSON.stringify({ from, to, subject, html, ...(attachments ? { attachments } : {}) }),
      signal,
    });
    text = await res.text();
  } catch (e) {
    if (signal.aborted) throw new Error(`Resend request timed out after ${requestTimeoutMs}ms`);
    throw e;
  }
  if (!res.ok) throw new Error(`Resend returned HTTP ${res.status}: ${text}`);
}

export async function runNotify(env, { fetchImpl = fetch, log = console.log, requestTimeoutMs } = {}) {
  if (!env.RESEND_API_KEY) return (log('RESEND_API_KEY not set; skipping email notification'), 0);
  const to = parseRecipients(env.RESEND_TO_EMAILS);
  if (!to.length) return (log('RESEND_TO_EMAILS has no valid addresses; skipping email notification'), 0);
  if (!env.RESEND_FROM_EMAIL) return (log('RESEND_FROM_EMAIL not set; skipping email notification'), 0);
  const dir = stateDir(env);
  const read = (f) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8') : '');
  const status = env.JOB_STATUS || 'failure';
  const running = read('running-stage.txt').trim();
  const failedStep = read('failed-step.txt').trim() || (running ? `${running} (the job was cancelled or timed out while this stage was running)` : '');
  const fullLog = read('last-stage.log');
  const logTail = fullLog.split('\n').slice(-60).join('\n');
  const repo = env.GITHUB_REPOSITORY || 'unknown/repo';
  const { subject, html } = buildEmail({
    status, failedStep, repo, branch: env.GITHUB_REF_NAME || '', sha: env.GITHUB_SHA || '',
    runUrl: `https://github.com/${repo}/actions/runs/${env.GITHUB_RUN_ID || ''}`,
    commitMsg: (env.COMMIT_MESSAGE || '').split('\n')[0], author: env.COMMIT_AUTHOR || '', logTail,
  });
  const failed = status.toLowerCase() !== 'success';
  const attachments = failed && fullLog ? [{ filename: 'stage.log', content: Buffer.from(fullLog).toString('base64') }] : undefined;
  try {
    await sendEmail({ apiKey: env.RESEND_API_KEY, from: env.RESEND_FROM_EMAIL, to, subject, html, attachments, fetchImpl, requestTimeoutMs });
    log(`Email sent to ${to.length} recipient(s)`);
    return 0;
  } catch (e) {
    // A notification outage must not turn a good deploy red.
    log(`::warning::Failed to send email: ${e.message}`);
    return 0;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await runNotify(process.env));
}
