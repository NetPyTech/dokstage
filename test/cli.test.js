import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { main, parseArgs } from '../src/cli.js';

const makeIo = () => {
  const o = { out: '', err: '' };
  return { o, out: (s) => (o.out += s), err: (s) => (o.err += s) };
};

test('parseArgs splits command, positionals and boolean flags', () => {
  assert.deepEqual(parseArgs(['add', 'test', '--force']), {
    command: 'add',
    positional: ['test'],
    flags: { force: true },
  });
});

test('parseArgs reads --key=value flags', () => {
  assert.equal(parseArgs(['init', '--runner=staging']).flags.runner, 'staging');
});

test('main returns 2 and prints usage naming every command for an unknown command', async () => {
  const io = makeIo();
  assert.equal(await main(['nope'], io), 2);
  for (const c of ['init', 'add', 'steps', 'doctor', 'upgrade', 'dokploy']) {
    assert.match(io.o.err, new RegExp(c));
  }
});

test('main --version prints the package.json version', async () => {
  const io = makeIo();
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  assert.equal(await main(['--version'], io), 0);
  assert.match(io.o.out, new RegExp(version.replace(/\./g, '\\.')));
});

test('unknown flags are rejected with exit 2 (so "--dryrun" can never run a real init)', async () => {
  const io = makeIo();
  assert.equal(await main(['init', '--dryrun'], io), 2);
  assert.match(io.o.err, /--dryrun/);
  assert.match(io.o.err, /--dry-run/);
  const io2 = makeIo();
  assert.equal(await main(['doctor', '--onrunner'], io2), 2);
  assert.match(io2.o.err, /--on-runner/);
  const io3 = makeIo();
  assert.equal(await main(['steps', '--help'], io3), 0);
});

test('an unexpected error in a command is one clear line and exit 1, not a stack trace', async () => {
  const { commands } = await import('../src/commands/index.js');
  const original = commands.steps;
  commands.steps = async () => { throw new Error('boom'); };
  try {
    const io = makeIo();
    assert.equal(await main(['steps'], io), 1);
    assert.match(io.o.err, /^dokstage: boom\n$/);
  } finally {
    commands.steps = original;
  }
});

test('single-dash and valued flags are not silently accepted: -h shows help, -y is rejected, --yes=false is rejected', async () => {
  const a = makeIo();
  assert.equal(await main(['init', '-h'], a), 0);
  assert.match(a.o.out, /usage: dokstage/);
  const b = makeIo();
  assert.equal(await main(['init', '-y'], b), 2);
  assert.match(b.o.err, /-y/);
  const c = makeIo();
  assert.equal(await main(['init', '--yes=false'], c), 2);
  assert.match(c.o.err, /does not take a value/);
});
