// A small SMTP client (no dependencies): TLS from the start on port 465, STARTTLS on any other port, AUTH PLAIN or LOGIN.
import net from 'node:net';
import tls from 'node:tls';
import { randomUUID } from 'node:crypto';

const CRLF = '\r\n';
const clean = (s) => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
const b64 = (s) => Buffer.from(s).toString('base64');
const wrap = (s) => (s.match(/.{1,76}/g) ?? []).join(CRLF);

// `track` receives each socket the moment it exists, so a connect that never finishes can still be closed at the timeout.
// `tlsOptions` (for example { ca }) lets a caller trust a private certificate authority.
export function createTransport(tlsOptions = {}) {
  const name = (host) => (net.isIP(host) ? {} : { servername: host }); // an IP address is not a valid TLS server name
  return {
    connect: ({ host, port, secure, track }) => new Promise((resolve, reject) => {
      const s = secure ? tls.connect({ host, port, ...name(host), ...tlsOptions }) : net.connect({ host, port });
      track?.(s);
      s.once(secure ? 'secureConnect' : 'connect', () => resolve(s));
      s.once('error', reject);
    }),
    startTls: (socket, host, track) => new Promise((resolve, reject) => {
      const s = tls.connect({ socket, ...name(host), ...tlsOptions });
      track?.(s);
      s.once('secureConnect', () => resolve(s));
      s.once('error', reject);
    }),
  };
}
export const defaultTransport = createTransport();

export function addressOf(value) {
  const text = String(value ?? '').trim();
  const angle = /<([^<>]*)>\s*$/.exec(text);
  const address = (angle ? angle[1] : text).trim();
  if (/[\r\n]/.test(text) || !/^[^\s<>",;()[\]\\@]+@[^\s<>",;()[\]\\@]+$/.test(address)) throw new Error(`Not a valid email address: ${clean(value)}`);
  return address;
}

// Header text with non-ASCII characters becomes RFC 2047 encoded words of at most 45 bytes each.
function encodeWord(text) {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  const chunks = [];
  let cur = '';
  for (const ch of text) {
    if (Buffer.byteLength(cur + ch) > 45) { chunks.push(cur); cur = ''; }
    cur += ch;
  }
  if (cur) chunks.push(cur);
  return chunks.map((c) => `=?UTF-8?B?${b64(c)}?=`).join(`${CRLF} `);
}

function fromHeader(from) {
  const text = clean(from);
  const named = /^(.*?)\s*<([^<>]+)>$/.exec(text);
  if (!named || !named[1]) return text;
  const raw = named[1];
  const name = /^".*"$/.test(raw) ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
  if (!/^[\x20-\x7e]*$/.test(name)) return `${encodeWord(name)} <${named[2]}>`;
  // a name with a comma, colon, @ ... must stay one quoted name, or it reads as several mailboxes
  return `${/[()<>@,;:\\".[\]]/.test(name) ? `"${name.replace(/[\\"]/g, '\\$&')}"` : name} <${named[2]}>`;
}

export function buildMime({ from, to, subject, html, text, attachments = [], now = new Date(), boundary = `dokstage-${randomUUID()}` }) {
  const sender = addressOf(from);
  const rcpts = to.map(addressOf);
  const headers = [
    `Date: ${now.toUTCString()}`,
    `From: ${fromHeader(from)}`,
    `To: ${rcpts.join(`,${CRLF} `)}`, // folded: many recipients on one line would pass the 998-character limit
    `Subject: ${encodeWord(clean(subject))}`,
    `Message-ID: <${randomUUID()}@${sender.split('@')[1]}>`,
    'MIME-Version: 1.0',
  ];
  const htmlPart = ['Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(html))];
  const alt = `alt-${boundary}`; // RFC 2046: an inner boundary must not start with the outer one
  const textPart = ['Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', wrap(b64(text ?? ''))];
  // plain text first and HTML last: mail programs show the last part they understand
  const body = text ? [`Content-Type: multipart/alternative; boundary="${alt}"`, '', ...[textPart, htmlPart].flatMap((p) => [`--${alt}`, ...p]), `--${alt}--`] : htmlPart;
  if (!attachments.length) return [...headers, ...body].join(CRLF) + CRLF;
  const parts = [body, ...attachments.map((a) => {
    const name = clean(a.filename).replace(/["\\]/g, '_');
    return [`Content-Type: application/octet-stream; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, 'Content-Transfer-Encoding: base64', '', wrap(a.content)];
  })];
  return [...headers, `Content-Type: multipart/mixed; boundary="${boundary}"`, '', ...parts.flatMap((p) => [`--${boundary}`, ...p]), `--${boundary}--`].join(CRLF) + CRLF;
}

// Reads server replies (one or more lines, the last as "250 text") and lets the caller wait for the next one.
function session(socket) {
  let buf = '';
  let cur = { code: 0, lines: [] };
  let ended = null;
  const replies = [];
  const waiters = [];
  const flush = () => {
    while (waiters.length && replies.length) waiters.shift().resolve(replies.shift());
    if (ended) while (waiters.length) waiters.shift().reject(ended);
  };
  const onData = (d) => {
    buf += d.toString('utf8');
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      const m = /^(\d{3})(?:([ -])(.*))?$/.exec(line); // a final line may be just the code ("250"), which RFC 5321 allows
      if (!m) continue;
      cur.code = Number(m[1]);
      cur.lines.push(m[3] ?? '');
      if (m[2] !== '-') { replies.push(cur); cur = { code: 0, lines: [] }; }
    }
    flush();
  };
  const end = (e) => { ended ??= e; flush(); };
  socket.on('data', onData);
  socket.on('error', end);
  socket.on('close', () => end(new Error('The SMTP server closed the connection')));
  const read = () => new Promise((resolve, reject) => { waiters.push({ resolve, reject }); flush(); });
  return {
    send: (line) => socket.write(line + CRLF),
    detach: () => socket.off('data', onData),
    async expect(codes, what) {
      const r = await read();
      if (!codes.includes(r.code)) throw new Error(`SMTP ${what} failed: ${r.code} ${r.lines.join(' ')}`.trim());
      return r;
    },
  };
}

async function run({ host, port, user, password, from, to, subject, html, text, attachments, hostname = 'dokstage', secure = Number(port) === 465, transport = defaultTransport }, sockets) {
  const sender = addressOf(from);
  const rcpts = to.map(addressOf);
  const message = buildMime({ from, to, subject, html, text, attachments });
  let sock = await transport.connect({ host, port: Number(port), secure, track: (x) => sockets.push(x) });
  sockets.push(sock);
  let s = session(sock);
  await s.expect([220], 'greeting');
  const ehlo = async () => {
    s.send(`EHLO ${hostname}`);
    return (await s.expect([250], 'EHLO')).lines.map((l) => l.toUpperCase());
  };
  let caps = await ehlo();
  if (!secure) {
    if (!caps.includes('STARTTLS')) throw new Error(`${host}:${port} does not offer STARTTLS, so nothing is sent (a login and the report must not travel unencrypted). Use port 465 or a server with STARTTLS`);
    s.send('STARTTLS');
    await s.expect([220], 'STARTTLS');
    s.detach();
    sock = await transport.startTls(sock, host, (x) => sockets.push(x));
    sockets.push(sock);
    s = session(sock);
    caps = await ehlo();
  }
  if (user) {
    if (caps.some((c) => /^AUTH[ =].*\bPLAIN\b/.test(c))) {
      s.send(`AUTH PLAIN ${b64(`\0${user}\0${password}`)}`);
      await s.expect([235], 'login');
    } else if (caps.some((c) => /^AUTH[ =].*\bLOGIN\b/.test(c))) {
      s.send('AUTH LOGIN');
      await s.expect([334], 'login');
      s.send(b64(user));
      await s.expect([334], 'login');
      s.send(b64(password));
      await s.expect([235], 'login');
    } else {
      throw new Error(`${host} offers no login method I support (PLAIN or LOGIN)`);
    }
  }
  s.send(`MAIL FROM:<${sender}>`);
  await s.expect([250], 'MAIL FROM');
  for (const [i, r] of rcpts.entries()) {
    s.send(`RCPT TO:<${r}>`);
    // by position, not address: MAIL_TO is a secret and GitHub masks only the whole value, not one address
    await s.expect([250, 251], `RCPT TO (recipient ${i + 1})`);
  }
  s.send('DATA');
  await s.expect([354], 'DATA');
  sock.write(`${message.replace(/^\./gm, '..')}.${CRLF}`);
  await s.expect([250], 'message');
  s.send('QUIT');
  // the message is already accepted: wait briefly for the goodbye so the server logs a clean session, but never fail or stall on it
  await new Promise((resolve) => {
    const t = setTimeout(resolve, 1000);
    s.expect([221], 'QUIT').catch(() => {}).then(() => { clearTimeout(t); resolve(); });
  });
}

export async function sendSmtp(opts) {
  const { timeoutMs = 30_000 } = opts;
  const sockets = [];
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`SMTP timed out after ${timeoutMs}ms`)), timeoutMs); });
  try {
    await Promise.race([run(opts, sockets), timeout]);
  } finally {
    clearTimeout(timer);
    for (const s of sockets) s.destroy();
  }
}
