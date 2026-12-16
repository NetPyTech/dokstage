import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { buildMime, addressOf, sendSmtp } from '../templates/runtime/smtp.mjs';
import { resolveMail, runNotify } from '../templates/runtime/notify.mjs';

// A tiny SMTP server on localhost that records what the client says.
async function fakeSmtp({ caps = ['AUTH PLAIN LOGIN', 'STARTTLS'], authReply = '235 ok', rcptReply = '250 ok', mailReply = '250 ok', afterStartTls = '', noQuitReply = false, silent = false } = {}) {
  const log = [];
  const state = { data: '' };
  const server = net.createServer((sock) => {
    sock.setEncoding('utf8');
    if (!silent) sock.write('220 fake ESMTP\r\n');
    let buf = '';
    let inData = false;
    let loginStage = 0;
    sock.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; log.push('<message>'); sock.write('250 queued\r\n'); } else state.data += `${line}\r\n`;
          continue;
        }
        log.push(line);
        const u = line.toUpperCase();
        if (loginStage === 1) { loginStage = 2; sock.write('334 UGFzc3dvcmQ6\r\n'); continue; }
        if (loginStage === 2) { loginStage = 0; sock.write(`${authReply}\r\n`); continue; }
        if (u.startsWith('EHLO')) { const l = ['fake', ...caps]; sock.write(`${l.map((c, n) => `250${n < l.length - 1 ? '-' : ' '}${c}`).join('\r\n')}\r\n`); }
        else if (u === 'STARTTLS') sock.write(`220 go ahead\r\n${afterStartTls ? `${afterStartTls}\r\n` : ''}`);
        else if (u === 'AUTH LOGIN') { loginStage = 1; sock.write('334 VXNlcm5hbWU6\r\n'); }
        else if (u.startsWith('AUTH PLAIN')) sock.write(`${authReply}\r\n`);
        else if (u.startsWith('MAIL FROM')) sock.write(`${mailReply}\r\n`);
        else if (u.startsWith('RCPT TO')) sock.write(`${typeof rcptReply === 'function' ? rcptReply(line) : rcptReply}\r\n`);
        else if (u === 'DATA') { inData = true; sock.write('354 go\r\n'); }
        else if (u === 'QUIT' && !noQuitReply) { sock.write('221 bye\r\n'); sock.end(); }
      }
    });
    sock.on('error', () => {});
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const seen = [];
  const transport = {
    connect: async (o) => { seen.push({ ...o }); const s = net.connect(port, '127.0.0.1'); await once(s, 'connect'); return s; },
    startTls: async (s) => { seen.push('starttls'); return s; },
  };
  return { log, state, seen, transport, close: () => server.close() };
}

const mail = (o = {}) => ({ host: 'smtp.example.test', port: 587, user: 'me@example.test', password: 'p@ss word', from: 'me@example.test', to: ['a@x.test', 'b@x.test'], subject: 'hello', html: '<b>hi</b>', ...o });
const b64 = (s) => Buffer.from(s).toString('base64');

test('buildMime makes a base64 HTML message with the required headers and an attachment', () => {
  const m = buildMime({ ...mail({ subject: '✅ [PASSED] CI/CD: acme/web' }), attachments: [{ filename: 'stage.log', content: b64('LOG LINE') }], boundary: 'BND', now: new Date('2026-12-15T10:00:00Z') });
  assert.match(m, /^Date: Tue, 15 Dec 2026 10:00:00 GMT\r\n/);
  for (const h of ['From: me@example.test', 'To: a@x.test,\r\n b@x.test', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="BND"']) assert.ok(m.includes(`${h}\r\n`), h);
  assert.match(m, /Message-ID: <[\w-]+@example\.test>/);
  const subject = m.match(/Subject: ((?:.+\r\n)(?: .+\r\n)*)/)[1];
  const words = [...subject.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)].map((x) => Buffer.from(x[1], 'base64').toString());
  assert.equal(words.join(''), '✅ [PASSED] CI/CD: acme/web');
  assert.ok(subject.split('\r\n').every((l) => l.length <= 76));
  assert.match(m, /Content-Type: text\/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\nPGI\+aGk8L2I\+/);
  assert.match(m, /Content-Disposition: attachment; filename="stage\.log"/);
  assert.ok(m.includes(b64('LOG LINE')));
  assert.ok(m.trimEnd().endsWith('--BND--'));
  assert.equal(/[^\r]\n/.test(m), false, 'every line ends in CRLF');
});

test('buildMime without attachments is a single HTML part, and header values cannot inject headers', () => {
  const m = buildMime(mail({ subject: 'a\r\nBcc: evil@x.test' }));
  assert.doesNotMatch(m, /multipart/);
  assert.equal(/^Bcc:/im.test(m), false);
  assert.match(m, /Subject: a Bcc: evil@x\.test\r\n/);
});

test('addressOf takes the address from "Name <a@b>" and refuses anything that could break the SMTP dialogue', () => {
  assert.equal(addressOf('CI Bot <ci@x.test>'), 'ci@x.test');
  assert.equal(addressOf(' ci@x.test '), 'ci@x.test');
  for (const bad of ['no-at-sign', 'a@x.test\r\nRCPT TO:<evil@x.test>', 'a b@x.test', '<>', 'a@x.test>,<b@y.test']) assert.throws(() => addressOf(bad), /valid email/i, bad);
});

test('port 465 uses TLS from the start, logs in with AUTH PLAIN and sends to every recipient', async () => {
  const srv = await fakeSmtp();
  await sendSmtp({ ...mail({ port: 465 }), transport: srv.transport });
  srv.close();
  assert.equal(srv.seen[0].secure, true);
  assert.equal(srv.seen.includes('starttls'), false);
  assert.ok(srv.log.includes(`AUTH PLAIN ${b64('\0me@example.test\0p@ss word')}`));
  assert.deepEqual(srv.log.filter((l) => /^(MAIL|RCPT)/.test(l)), ['MAIL FROM:<me@example.test>', 'RCPT TO:<a@x.test>', 'RCPT TO:<b@x.test>']);
  assert.ok(srv.log.includes('<message>'));
  assert.match(srv.state.data, /Subject: hello/);
});

test('any other port upgrades with STARTTLS, and logs in only after the upgrade', async () => {
  const srv = await fakeSmtp();
  await sendSmtp({ ...mail({ port: 587 }), transport: srv.transport });
  srv.close();
  assert.equal(srv.seen[0].secure, false);
  const order = srv.log.map((l) => l.split(' ')[0]);
  assert.ok(order.indexOf('STARTTLS') < order.indexOf('AUTH'), order.join());
  assert.equal(order.filter((x) => x === 'EHLO').length, 2, 'EHLO is repeated after STARTTLS');
});

test('a server without STARTTLS on a non-TLS port is refused before any login is sent', async () => {
  const srv = await fakeSmtp({ caps: ['AUTH PLAIN'] });
  await assert.rejects(sendSmtp({ ...mail(), transport: srv.transport }), /STARTTLS/);
  srv.close();
  assert.equal(srv.log.some((l) => /^AUTH/i.test(l)), false);
  assert.equal(JSON.stringify(srv.log).includes(b64('\0me@example.test')), false);
});

test('AUTH LOGIN is used when the server offers no AUTH PLAIN, and no login is attempted without a user', async () => {
  const srv = await fakeSmtp({ caps: ['AUTH LOGIN', 'STARTTLS'] });
  await sendSmtp({ ...mail(), transport: srv.transport });
  assert.ok(srv.log.includes('AUTH LOGIN'));
  assert.ok(srv.log.includes(b64('me@example.test')));
  assert.ok(srv.log.includes(b64('p@ss word')));
  const open = await fakeSmtp();
  await sendSmtp({ ...mail({ user: '', password: '' }), transport: open.transport });
  srv.close();
  open.close();
  assert.equal(open.log.some((l) => /^AUTH/i.test(l)), false);
});

test('a server that offers no supported login method is reported', async () => {
  const srv = await fakeSmtp({ caps: ['AUTH XOAUTH2', 'STARTTLS'] });
  await assert.rejects(sendSmtp({ ...mail(), transport: srv.transport }), /PLAIN or LOGIN/);
  srv.close();
});

test('a rejected login, recipient or silent server is an error that never repeats the password', async () => {
  const badLogin = await fakeSmtp({ authReply: '535 5.7.8 Username and Password not accepted' });
  await assert.rejects(sendSmtp({ ...mail(), transport: badLogin.transport }), (e) => /535/.test(e.message) && !e.message.includes('p@ss word') && !e.message.includes(b64('p@ss word')));
  const badRcpt = await fakeSmtp({ rcptReply: '550 no such user' });
  await assert.rejects(sendSmtp({ ...mail(), transport: badRcpt.transport }), /550/);
  const silent = await fakeSmtp({ silent: true });
  const t0 = Date.now();
  await assert.rejects(sendSmtp({ ...mail(), transport: silent.transport, timeoutMs: 150 }), /timed out/i);
  assert.ok(Date.now() - t0 < 2000);
  for (const s of [badLogin, badRcpt, silent]) s.close();
});

test('an invalid recipient is rejected before connecting', async () => {
  let connected = false;
  await assert.rejects(sendSmtp({ ...mail({ to: ['not-an-address'] }), transport: { connect: async () => { connected = true; } } }), /valid email/i);
  assert.equal(connected, false);
});

// --- choosing the provider -------------------------------------------------
test('resolveMail keeps old Resend setups working and lets the new names win', () => {
  const legacy = resolveMail({ RESEND_API_KEY: 'k', RESEND_TO_EMAILS: 'a@x.test', RESEND_FROM_EMAIL: 'f@x.test' });
  assert.deepEqual([legacy.provider, legacy.from, legacy.to], ['resend', 'f@x.test', ['a@x.test']]);
  const both = resolveMail({ MAIL_PROVIDER: 'RESEND', RESEND_API_KEY: 'k', MAIL_TO: 'n@x.test', RESEND_TO_EMAILS: 'old@x.test', MAIL_FROM: 'new@x.test', RESEND_FROM_EMAIL: 'old@x.test' });
  assert.deepEqual([both.from, both.to], ['new@x.test', ['n@x.test']]);
});

test('resolveMail fills in Gmail (host, port, sender) and strips the spaces Google puts in app passwords', () => {
  const g = resolveMail({ MAIL_PROVIDER: 'gmail', SMTP_USER: 'me@gmail.com', SMTP_PASSWORD: 'abcd efgh ijkl mnop', MAIL_TO: 'a@x.test' });
  assert.deepEqual(g.smtp, { host: 'smtp.gmail.com', port: 465, user: 'me@gmail.com', password: 'abcdefghijklmnop' });
  assert.equal(g.from, 'me@gmail.com');
});

test('resolveMail for smtp defaults to port 587 and says exactly what is missing', () => {
  const s = resolveMail({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'mail.x.test', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test' });
  assert.deepEqual(s.smtp, { host: 'mail.x.test', port: 587, user: '', password: '' });
  assert.match(resolveMail({ MAIL_PROVIDER: 'smtp', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test' }).problem, /SMTP_HOST/);
  assert.match(resolveMail({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_TO: 'a@x.test' }).problem, /MAIL_FROM/);
  assert.match(resolveMail({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_FROM: 'f@x.test' }).problem, /MAIL_TO/);
  assert.match(resolveMail({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', SMTP_PORT: 'abc', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test' }).problem, /SMTP_PORT/);
  assert.match(resolveMail({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', SMTP_USER: 'u', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test' }).problem, /SMTP_PASSWORD/);
  assert.match(resolveMail({ MAIL_PROVIDER: 'gmail', MAIL_TO: 'a@x.test' }).problem, /SMTP_USER/);
  assert.match(resolveMail({ MAIL_PROVIDER: 'resend', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test' }).problem, /RESEND_API_KEY/);
});

test('resolveMail: "none" and nothing-at-all skip quietly; an unknown provider is a problem', () => {
  assert.ok(resolveMail({ MAIL_PROVIDER: 'none', RESEND_API_KEY: 'k' }).skip);
  assert.ok(resolveMail({}).skip);
  assert.match(resolveMail({ MAIL_PROVIDER: 'sendgrid' }).problem, /resend, gmail, smtp or none/);
});

test('runNotify sends through SMTP (not fetch) and a send failure is only a warning that hides the password', async () => {
  const env = { MAIL_PROVIDER: 'smtp', SMTP_HOST: 'mail.x.test', SMTP_PORT: '2525', SMTP_USER: 'u', SMTP_PASSWORD: 'hunter2-secret', MAIL_FROM: 'ci@x.test', MAIL_TO: 'a@x.test, b@x.test', JOB_STATUS: 'failure' };
  let fetched = false;
  const sent = [];
  const logs = [];
  assert.equal(await runNotify(env, { fetchImpl: async () => { fetched = true; }, smtp: async (o) => { sent.push(o); }, log: (m) => logs.push(m) }), 0);
  assert.equal(fetched, false);
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].host, sent[0].port, sent[0].user, sent[0].password, sent[0].from, sent[0].to], ['mail.x.test', 2525, 'u', 'hunter2-secret', 'ci@x.test', ['a@x.test', 'b@x.test']]);
  assert.match(sent[0].subject, /\[FAILED\]/);
  const logs2 = [];
  assert.equal(await runNotify(env, { smtp: async () => { throw new Error('SMTP login failed: 535 denied'); }, log: (m) => logs2.push(m) }), 0);
  assert.match(logs2.join('\n'), /::warning::.*535/);
  assert.equal(logs2.join('\n').includes('hunter2-secret'), false);
});

test('runNotify with Resend still posts to the Resend API', async () => {
  let url;
  await runNotify({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test', JOB_STATUS: 'success' }, { fetchImpl: async (u) => { url = u; return { ok: true, text: async () => '' }; }, smtp: async () => { throw new Error('must not be used'); }, log: () => {} });
  assert.equal(url, 'https://api.resend.com/emails');
});

// --- the email itself --------------------------------------------------------
import { buildEmail } from '../templates/runtime/notify.mjs';

const info = { repo: 'acme/web', branch: 'staging', sha: 'abcdef1234567', runUrl: 'https://github.com/acme/web/actions/runs/9', commitMsg: 'fix: login', author: 'Sam' };

test('the email says passed, failed or cancelled in the subject, the headline and a plain-text copy', () => {
  const ok = buildEmail({ ...info, status: 'success' });
  const bad = buildEmail({ ...info, status: 'failure', failedStep: 'Dokploy deploy', logTail: 'boom', logAttached: true });
  const stop = buildEmail({ ...info, status: 'cancelled', failedStep: 'Trivy scan (the job was cancelled or timed out while this stage was running)' });
  assert.match(ok.subject, /^✅ \[PASSED\] CI\/CD: acme\/web \(staging - abcdef1\)$/);
  assert.match(bad.subject, /^🚨 \[FAILED\]/);
  assert.match(stop.subject, /^⚠️ \[CANCELLED\]/);
  assert.match(ok.html, /deployed/i);
  assert.match(bad.html, /failed at Dokploy deploy/i);
  assert.match(stop.html, /cancelled or timed out/i);
  assert.match(stop.html, /Trivy scan/);
  for (const e of [ok, bad, stop]) {
    assert.ok(e.text.length > 40 && !/<[a-z]/i.test(e.text), 'plain text, no tags');
    assert.ok(e.text.includes('https://github.com/acme/web/actions/runs/9') && e.text.includes('acme/web') && e.text.includes('abcdef1'));
  }
  assert.match(bad.text, /Dokploy deploy/);
  assert.match(bad.text, /boom/);
});

test('the email works in dark mode and on a phone, has a preview line, and loads nothing from the internet', () => {
  const e = buildEmail({ ...info, status: 'failure', failedStep: 'Gitleaks', logTail: 'x', logAttached: true });
  assert.match(e.html, /<meta name="color-scheme" content="light dark">/);
  assert.match(e.html, /@media \(prefers-color-scheme: dark\)/);
  assert.match(e.html, /@media \(max-width: ?\d+px\)/);
  assert.match(e.html, /<html lang="en"/);
  assert.match(e.html, /display:none[^"]*">[^<]*Gitleaks[^<]*acme\/web/, 'hidden preview text for the inbox list');
  assert.equal(/<img|<link|<script|url\(|@import/i.test(e.html), false, 'no remote content (it would track opens and be blocked)');
  assert.match(e.html, /href="https:\/\/github\.com\/acme\/web\/actions\/runs\/9"/);
  assert.match(e.html, /href="https:\/\/github\.com\/acme\/web\/commit\/abcdef1234567"/);
});

test('the log is readable: colour codes are removed, the "attached" note only appears when a log is attached, and everything is escaped', () => {
  const e = buildEmail({ ...info, status: 'failure', failedStep: 'Lint', logTail: '\u001b[31mERROR\u001b[0m <b>x</b>\nline 2', logAttached: true, commitMsg: '<i>hi</i>', author: 'A&B' });
  assert.doesNotMatch(e.html, /\u001b|\[31m/);
  assert.doesNotMatch(e.text, /\u001b|\[31m/);
  assert.match(e.html, /ERROR &lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(e.html, /<i>hi<\/i>|<b>x<\/b>/);
  assert.match(e.html, /A&amp;B/);
  assert.match(e.html, /attached as stage\.log/);
  assert.doesNotMatch(buildEmail({ ...info, status: 'failure', failedStep: 'Lint', logTail: 'x' }).html, /attached/);
  assert.doesNotMatch(buildEmail({ ...info, status: 'success', logTail: 'ignored' }).html, /ignored/);
});

test('buildMime with a plain-text copy makes multipart/alternative, nested inside mixed when there are attachments', () => {
  const alt = buildMime({ ...mail(), text: 'plain body', boundary: 'BND' });
  assert.match(alt, /Content-Type: multipart\/alternative; boundary="alt-BND"/);
  assert.ok(alt.indexOf('text/plain') < alt.indexOf('text/html'), 'plain first, HTML last (the last part is the preferred one)');
  assert.ok(alt.includes(b64('plain body')));
  assert.ok(alt.trimEnd().endsWith('--alt-BND--'));
  const both = buildMime({ ...mail(), text: 'plain body', attachments: [{ filename: 'stage.log', content: b64('L') }], boundary: 'BND' });
  assert.match(both, /Content-Type: multipart\/mixed; boundary="BND"/);
  assert.ok(both.indexOf('alt-BND') < both.indexOf('filename="stage.log"'));
  assert.ok(both.trimEnd().endsWith('--BND--'));
});

test('Resend and SMTP both receive the plain-text copy', async () => {
  const env = { MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test', JOB_STATUS: 'success' };
  const sent = [];
  await runNotify(env, { smtp: async (o) => sent.push(o), log: () => {} });
  assert.ok(sent[0].text.includes('PASSED') || sent[0].text.toLowerCase().includes('passed'));
  let body;
  await runNotify({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test', JOB_STATUS: 'success' }, { fetchImpl: async (_u, init) => { body = JSON.parse(init.body); return { ok: true, text: async () => '' }; }, log: () => {} });
  assert.ok(body.text && body.html);
});

// --- second code review -------------------------------------------------------
test('a connect that never finishes is cut off at the timeout and its socket is destroyed', async () => {
  let destroyed = 0;
  const fake = { destroy: () => { destroyed++; }, on() {}, once() {}, off() {} };
  const hangs = { connect: ({ track }) => { track(fake); return new Promise(() => {}); }, startTls: async () => {} };
  const t0 = Date.now();
  await assert.rejects(sendSmtp({ ...mail(), transport: hangs, timeoutMs: 100 }), /timed out/i);
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(destroyed, 1);
});

test('a display name with a comma or other special character stays one quoted name', () => {
  const header = (from) => buildMime({ ...mail({ from }) }).match(/^From: (.*)$/m)[1];
  assert.equal(header('"Acme, Inc" <ci@x.test>'), '"Acme, Inc" <ci@x.test>');
  assert.equal(header('Acme <ci@x.test>'), 'Acme <ci@x.test>');
  assert.equal(header('"Say \\"hi\\"" <ci@x.test>'), '"Say \\"hi\\"" <ci@x.test>');
});

test('an apostrophe in the local part of an address is accepted', () => {
  assert.equal(addressOf("o'brien@x.test"), "o'brien@x.test");
  assert.deepEqual(resolveMail({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_FROM: 'f@x.test', MAIL_TO: "dev@x.test, o'brien@x.test" }).to, ['dev@x.test', "o'brien@x.test"]);
});

test('the old RESEND_FROM_EMAIL / RESEND_TO_EMAILS names are only a fallback for Resend, never for another provider', () => {
  const stale = { RESEND_FROM_EMAIL: 'old@resend.test', RESEND_TO_EMAILS: 'old-to@x.test' };
  assert.match(resolveMail({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_TO: 'a@x.test', ...stale }).problem, /MAIL_FROM/);
  assert.match(resolveMail({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_FROM: 'f@x.test', ...stale }).problem, /MAIL_TO/);
  assert.match(resolveMail({ MAIL_PROVIDER: 'gmail', SMTP_USER: 'me@gmail.com', SMTP_PASSWORD: 'p', RESEND_TO_EMAILS: 'old-to@x.test' }).problem, /MAIL_TO/);
  assert.equal(resolveMail({ MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', ...stale }).from, 'old@resend.test');
});

// --- third code review ------------------------------------------------------------
import { createTransport } from '../templates/runtime/smtp.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';

test('a bare "250" reply (no text) is a complete reply, not a 30 second hang', async () => {
  const srv = await fakeSmtp({ mailReply: '250' });
  await sendSmtp({ ...mail(), transport: srv.transport, timeoutMs: 3000 });
  srv.close();
  assert.ok(srv.log.includes('<message>'));
});

test('replies that arrive in the same chunk as the STARTTLS go-ahead are dropped, so a man in the middle cannot add login methods', async () => {
  const srv = await fakeSmtp({ caps: ['STARTTLS'], afterStartTls: '250 AUTH PLAIN' });
  await assert.rejects(sendSmtp({ ...mail(), transport: srv.transport }), /PLAIN or LOGIN/);
  srv.close();
  assert.equal(srv.log.some((l) => /^AUTH/i.test(l)), false, 'no login was sent on the strength of an injected reply');
});

test('a rejected login reports exactly what the server said, nothing from our side', async () => {
  const srv = await fakeSmtp({ authReply: '535 5.7.8 rejected' });
  await assert.rejects(sendSmtp({ ...mail(), transport: srv.transport }), (e) => e.message === 'SMTP login failed: 535 5.7.8 rejected');
  srv.close();
});

test('the From header encodes a non-ASCII display name and the SMTP path carries the log attachment only for a failure', async () => {
  const from = buildMime({ ...mail({ from: 'Zoë CI <ci@x.test>' }) }).match(/^From: (.*)$/m)[1];
  assert.match(from, /^=\?UTF-8\?B\?[^?]+\?= <ci@x\.test>$/);
  assert.equal(Buffer.from(from.match(/B\?([^?]+)/)[1], 'base64').toString(), 'Zoë CI');
  const dir = mkdtempSync(join(tmpdir(), 'dokmail-'));
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(dir, 'dokstage'));
  writeFileSync(join(dir, 'dokstage/stages.jsonl'), `${JSON.stringify({ id: 'Lint', name: 'Lint', status: 'failed', log: 'the full log' })}\n`);
  const env = { MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_FROM: 'f@x.test', MAIL_TO: 'a@x.test', RUNNER_TEMP: dir };
  const sent = [];
  await runNotify({ ...env, JOB_STATUS: 'failure' }, { smtp: async (o) => sent.push(o), log: () => {} });
  await runNotify({ ...env, JOB_STATUS: 'success' }, { smtp: async (o) => sent.push(o), log: () => {} });
  assert.equal(sent[0].attachments[0].filename, 'stage.log');
  assert.equal(Buffer.from(sent[0].attachments[0].content, 'base64').toString(), 'the full log');
  assert.equal(sent[1].attachments, undefined);
});

test('"none" and "not set" both say that email is off, without claiming a variable is missing', () => {
  for (const env of [{}, { MAIL_PROVIDER: 'none' }]) assert.match(resolveMail(env).skip, /Email notifications are off/);
  assert.doesNotMatch(resolveMail({ MAIL_PROVIDER: 'none' }).skip, /not set/);
});

// Real TLS and STARTTLS against a localhost server, with a certificate made for the test (needs openssl; skipped without it).
const openssl = spawnSync('openssl', ['version']).status === 0;
test('real TLS (port-465 style) and real STARTTLS both deliver a message and send the login only after encryption', { skip: !openssl && 'openssl is not installed' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dokmail-tls-'));
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1']);
  assert.equal(made.status, 0, String(made.stderr));
  const key = readFileSync(join(dir, 'k.pem'));
  const cert = readFileSync(join(dir, 'c.pem'));
  const seen = [];
  const talk = (sock, tag, greet) => {
    let buf = '';
    let data = false;
    sock.setEncoding('utf8');
    if (greet) sock.write('220 localhost\r\n');
    sock.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const l = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (data) { if (l === '.') { data = false; seen.push(`${tag}:DONE`); sock.write('250 ok\r\n'); } continue; }
        seen.push(`${tag}:${l.replace(/^(AUTH PLAIN ).*/, '$1***')}`);
        if (/^EHLO/.test(l)) sock.write(`250-localhost\r\n${tag === 'tls' ? '250-AUTH PLAIN\r\n' : ''}250 8BITMIME\r\n`);
        else if (/^AUTH PLAIN/.test(l)) sock.write('235 ok\r\n');
        else if (/^(MAIL|RCPT)/.test(l)) sock.write('250 ok\r\n');
        else if (l === 'DATA') { data = true; sock.write('354 go\r\n'); }
        else if (l === 'QUIT') sock.end();
      }
    });
    sock.on('error', () => {});
  };
  const implicit = tls.createServer({ key, cert }, (s) => talk(s, 'tls', true));
  const starttls = net.createServer((raw) => {
    raw.setEncoding('utf8');
    raw.write('220 localhost\r\n');
    let buf = '';
    raw.on('data', function onData(c) {
      buf += c;
      if (/EHLO[^\r]*\r\n$/.test(buf) && !buf.includes('STARTTLS')) { seen.push('plain:EHLO'); raw.write('250-localhost\r\n250 STARTTLS\r\n'); buf = ''; }
      else if (buf.includes('STARTTLS\r\n')) {
        seen.push('plain:STARTTLS');
        raw.removeListener('data', onData);
        raw.write('220 go\r\n');
        const up = new tls.TLSSocket(raw, { key, cert, isServer: true });
        talk(up, 'tls', false);
      }
    });
    raw.on('error', () => {});
  });
  for (const s of [implicit, starttls]) { s.listen(0, '127.0.0.1'); await once(s, 'listening'); }
  const transport = createTransport({ ca: cert });
  const base = { host: '127.0.0.1', user: 'u', password: 'pw', from: 'ci@x.test', to: ['a@x.test'], subject: 's', html: '<b>x</b>', transport, timeoutMs: 8000 };
  try {
    await sendSmtp({ ...base, port: implicit.address().port, secure: true });
    await sendSmtp({ ...base, port: starttls.address().port });
    await assert.rejects(sendSmtp({ ...base, port: implicit.address().port, secure: true, transport: createTransport() }), /self.signed|certificate|unable to verify/i, 'a certificate that is not trusted is refused');
  } finally {
    implicit.close();
    starttls.close();
  }
  assert.deepEqual(seen.filter((x) => x.startsWith('plain:')), ['plain:EHLO', 'plain:STARTTLS'], 'before encryption only EHLO and STARTTLS are sent');
  assert.equal(seen.some((x) => x.startsWith('plain:AUTH')), false);
  assert.ok(seen.filter((x) => x === 'tls:AUTH PLAIN ***').length >= 2);
  assert.ok(seen.filter((x) => x === 'tls:DONE').length >= 2);
});

// --- fourth code review --------------------------------------------------------
test('the footer and the plain text say MAIL_PROVIDER is a variable (a secret of that name is ignored)', () => {
  const e = buildEmail({ ...info, status: 'success' });
  for (const part of [e.html, e.text]) {
    assert.match(part, /MAIL_PROVIDER/);
    assert.match(part, /variable/);
    assert.doesNotMatch(part, /MAIL_PROVIDER[^.]*secret|secret[^.]*MAIL_PROVIDER/i);
  }
});

test('one bad address in MAIL_TO is reported and skipped, and the valid recipients still get the report', async () => {
  const r = resolveMail({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_FROM: 'f@x.test', MAIL_TO: 'dev@x.test, typo@, a@b@c' });
  assert.deepEqual(r.to, ['dev@x.test']);
  assert.deepEqual(r.ignored, ['typo@', 'a@b@c']);
  assert.match(resolveMail({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_FROM: 'f@x.test', MAIL_TO: 'typo@' }).problem, /MAIL_TO/);
  const sent = [];
  const logs = [];
  await runNotify({ MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', MAIL_FROM: 'f@x.test', MAIL_TO: 'dev@x.test, typo@', JOB_STATUS: 'success' }, { smtp: async (o) => sent.push(o), log: (m) => logs.push(m) });
  assert.deepEqual(sent[0].to, ['dev@x.test']);
  assert.match(logs.join('\n'), /::warning::Ignoring 1 invalid entry in MAIL_TO/);
  assert.doesNotMatch(logs.join('\n'), /typo@/, 'MAIL_TO is a secret: its text stays out of the log');
});

test('sendSmtp is not held up by a server that never answers QUIT, and waits for the 221 when there is one', async () => {
  const mute = await fakeSmtp({ noQuitReply: true });
  const t0 = Date.now();
  await sendSmtp({ ...mail(), transport: mute.transport, timeoutMs: 10000 });
  assert.ok(Date.now() - t0 < 3000, 'bounded wait for QUIT');
  mute.close();
  const polite = await fakeSmtp();
  await sendSmtp({ ...mail(), transport: polite.transport });
  polite.close();
  assert.ok(polite.log.includes('QUIT'));
});

test('the To: header is folded, so many recipients stay under the 998-character line limit', () => {
  const to = Array.from({ length: 60 }, (_, i) => `recipient-${i}@long-domain-name.example.test`);
  const m = buildMime({ ...mail({ to }), boundary: 'BND' });
  assert.ok(m.split('\r\n').every((l) => l.length <= 998));
  const header = m.match(/\r\nTo: ((?:.+\r\n)(?: .+\r\n)*)/)[1];
  assert.deepEqual(header.split(',').map((a) => a.trim()), to);
});

test('the inner multipart/alternative boundary does not start with the outer one (RFC 2046)', () => {
  const both = buildMime({ ...mail(), text: 'plain body', attachments: [{ filename: 'stage.log', content: b64('L') }], boundary: 'BND' });
  const [outer, inner] = [...both.matchAll(/boundary="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(outer, 'BND');
  assert.ok(inner && !inner.startsWith(outer), inner);
});

test('a refused recipient is named by position, and no address the server or Resend echoes reaches the warning', async () => {
  // MAIL_TO is a secret, but GitHub masks only its whole value, not one address in it
  const env = { MAIL_PROVIDER: 'smtp', SMTP_HOST: 'h', SMTP_PORT: '587', MAIL_FROM: 'ci@x.test', MAIL_TO: 'a@x.test, b@x.test', JOB_STATUS: 'success' };
  const srv = await fakeSmtp({ rcptReply: (l) => (l.includes('b@x.test') ? '550 5.1.1 <b@x.test>: no such user here' : '250 ok') });
  const logs = [];
  assert.equal(await runNotify(env, { smtp: (o) => sendSmtp({ ...o, transport: srv.transport }), log: (m) => logs.push(m) }), 0);
  srv.close();
  const smtpWarning = logs.join('\n');
  assert.match(smtpWarning, /::warning::.*RCPT TO \(recipient 2\).*550/);
  for (const a of ['a@x.test', 'b@x.test']) assert.equal(smtpWarning.includes(a), false, smtpWarning);
  const resend = [];
  const fetchImpl = async () => ({ ok: false, status: 422, text: async () => '{"message":"Invalid `to` field: b@x.test is not valid"}' });
  await runNotify({ ...env, MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k' }, { fetchImpl, log: (m) => resend.push(m) });
  assert.match(resend.join('\n'), /HTTP 422/);
  assert.equal(resend.join('\n').includes('b@x.test'), false, resend.join('\n'));
  // an address inside another, a server that changes case, and the bare sender from a named MAIL_FROM secret
  const tricky = [];
  const echo = async () => ({ ok: false, status: 422, text: async () => 'refused BA@X.TEST and a@x.test; sender ci@x.test' });
  await runNotify({ ...env, MAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', MAIL_TO: 'a@x.test, ba@x.test', MAIL_FROM: 'CI <ci@x.test>' }, { fetchImpl: echo, log: (m) => tricky.push(m) });
  assert.match(tricky.join('\n'), /refused <recipient> and <recipient>; sender <sender>$/);
});
