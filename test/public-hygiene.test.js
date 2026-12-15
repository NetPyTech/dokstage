import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('..', import.meta.url));
const listed = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' });
const live = { skip: listed.status === 0 ? false : 'not a git work tree' };
const files = listed.stdout.split('\n').filter((f) => f && f !== 'test/public-hygiene.test.js' && f !== 'package-lock.json');
const textOf = (f) => {
  try {
    return readFileSync(`${root}${f}`, 'utf8');
  } catch {
    return null;
  }
};

// IPv4 addresses that are fine to publish: documentation ranges, loopback, private ranges, "any", broadcast.
const SAFE_IP = /^(0\.0\.0\.0|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|255\.255\.255\.255|1\.2\.3\.4)/;
export function findPublicIps(text) {
  return [...text.matchAll(/(?<![\d.])((?:\d{1,3}\.){3}\d{1,3})(?![\d.])/g)]
    .map((m) => m[1])
    .filter((ip) => ip.split('.').every((n) => Number(n) <= 255) && !SAFE_IP.test(ip));
}

test('the IP detector flags a real-looking address and allows documentation ranges', () => {
  assert.deepEqual(findPublicIps('host 8.8.4.4 and 203.0.113.9 and 127.0.0.1 and 192.168.1.5 and 10.0.0.1'), ['8.8.4.4']);
  assert.deepEqual(findPublicIps('version 8.30.1 and 1.2.3'), []);
});

test('no file that would be published contains a real-looking IP address', live, () => {
  const hits = files.flatMap((f) => (textOf(f) === null ? [] : findPublicIps(textOf(f)).map((ip) => `${f}: ${ip}`)));
  assert.deepEqual(hits, []);
});

// The list of private identifiers must not be in the public repo, or this guard would itself leak them.
// Keep them one per line in the git-ignored file `.private-markers` (or in DOKSTAGE_PRIVATE_MARKERS, comma separated).
const markers = (process.env.DOKSTAGE_PRIVATE_MARKERS ? process.env.DOKSTAGE_PRIVATE_MARKERS.split(',') : existsSync(`${root}.private-markers`) ? readFileSync(`${root}.private-markers`, 'utf8').split('\n') : [])
  .map((m) => m.trim())
  .filter((m) => m && !m.startsWith('#'));

test('no file that would be published contains one of the maintainers\' private identifiers', { skip: live.skip || (markers.length ? false : 'no .private-markers file or DOKSTAGE_PRIVATE_MARKERS on this machine') }, () => {
  const hits = files.flatMap((f) => {
    const text = textOf(f);
    return text === null ? [] : markers.filter((m) => text.includes(m)).map((m) => `${f}: marker #${markers.indexOf(m) + 1}`);
  });
  assert.deepEqual(hits, []);
});

test('the markers file itself is git-ignored and never published', live, () => {
  const ignored = spawnSync('git', ['check-ignore', '-q', '.private-markers'], { cwd: root });
  assert.equal(ignored.status, 0, '.private-markers must be listed in .gitignore');
  assert.equal(files.includes('.private-markers'), false);
});
