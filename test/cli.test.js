import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

// dokstage skill: copies the bundled agent skill into the folders coding agents read
const SKILL_SRC = new URL('../skills/dokstage/SKILL.md', import.meta.url);
const skillTargets = (home) => ['.agents/skills', '.claude/skills'].map((d) => join(home, d, 'dokstage', 'SKILL.md'));

test('skill installs SKILL.md into ~/.agents/skills and ~/.claude/skills, creating missing folders', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dokstage-home-'));
  const io = makeIo();
  assert.equal(await main(['skill'], io, { home }), 0);
  for (const p of skillTargets(home)) assert.equal(readFileSync(p, 'utf8'), readFileSync(SKILL_SRC, 'utf8'), p);
  assert.match(io.o.out, /installed .*\.agents/);
  assert.match(io.o.out, /installed .*\.claude/);
});

test('skill reports updated vs already up to date, so an agent knows to re-read it', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dokstage-home-'));
  await main(['skill'], makeIo(), { home });
  const again = makeIo();
  assert.equal(await main(['skill'], again, { home }), 0);
  assert.equal(again.o.out.match(/already up to date/g)?.length, 2);
  const [agents, claude] = skillTargets(home);
  writeFileSync(claude, 'old');
  const third = makeIo();
  assert.equal(await main(['skill'], third, { home }), 0);
  assert.ok(third.o.out.includes(`updated ${claude}`), third.o.out);
  assert.ok(third.o.out.includes(`already up to date ${agents}`), third.o.out);
  assert.equal(readFileSync(claude, 'utf8'), readFileSync(SKILL_SRC, 'utf8'));
});

test('skill reports updated for both targets when ~/.claude/skills/dokstage is a symlink to ~/.agents/skills/dokstage', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dokstage-home-'));
  const [agents, claude] = skillTargets(home);
  mkdirSync(join(home, '.agents/skills/dokstage'), { recursive: true });
  mkdirSync(join(home, '.claude/skills'), { recursive: true });
  symlinkSync(join(home, '.agents/skills/dokstage'), join(home, '.claude/skills/dokstage'));
  writeFileSync(agents, 'old');
  const io = makeIo();
  assert.equal(await main(['skill'], io, { home }), 0);
  assert.ok(io.o.out.includes(`updated ${agents}`), io.o.out);
  assert.ok(io.o.out.includes(`updated ${claude}`), io.o.out);
  assert.equal(readFileSync(claude, 'utf8'), readFileSync(SKILL_SRC, 'utf8'));
});

test('skill still installs into ~/.claude/skills when ~/.agents cannot be written, and exits 1', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dokstage-home-'));
  writeFileSync(join(home, '.agents'), ''); // a file where a folder is needed: mkdir fails, even as root
  const io = makeIo();
  assert.equal(await main(['skill'], io, { home }), 1);
  const [agents, claude] = skillTargets(home);
  assert.equal(readFileSync(claude, 'utf8'), readFileSync(SKILL_SRC, 'utf8'));
  assert.ok(io.o.err.includes(`could not install ${agents}`), io.o.err);
});

test('skill needs no git repository (it runs from npx anywhere)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dokstage-home-'));
  const exec = () => ({ status: 128, stdout: '', stderr: 'not a git repository' });
  assert.equal(await main(['skill'], makeIo(), { home, exec }), 0);
});

test('skill takes no arguments or flags', async () => {
  const home = mkdtempSync(join(tmpdir(), 'dokstage-home-'));
  assert.equal(await main(['skill', 'x'], makeIo(), { home }), 2);
  assert.equal(await main(['skill', '--force'], makeIo(), { home }), 2);
});
