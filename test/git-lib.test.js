import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers.js';
import { findBrokenGitlinks } from '../src/lib/git.js';
import doctor from '../src/commands/doctor.js';
import init from '../src/commands/init.js';

const lsFiles = (...paths) => ({ status: 0, stdout: paths.map((p) => `160000 ${'a'.repeat(40)} 0\t${p}`).join('\n') + '\n100644 aaaa 0\tREADME.md\n', stderr: '' });

test('a gitlink with no .gitmodules entry is reported; one that is declared is not', () => {
  const cwd = makeRepo({ '.gitmodules': '[submodule "lib"]\n\tpath = lib\n\turl = https://x/y.git\n' });
  assert.deepEqual([...findBrokenGitlinks(cwd, () => lsFiles('dokstage', 'lib'))], ['dokstage']);
  assert.deepEqual([...findBrokenGitlinks(makeRepo(), () => lsFiles())], []);
});

test('findBrokenGitlinks returns [] outside a git repo instead of throwing', () => {
  assert.deepEqual([...findBrokenGitlinks(makeRepo(), () => ({ status: 128, stdout: '', stderr: 'not a repo' }))], []);
});

const ctxFor = (cwd, exec, flags = {}) => {
  const o = { out: '', err: '' };
  const gh = { assertReady: () => ({ repo: 'o/r' }), listSecrets: () => [], listVariables: () => [], getVariable: () => 'ubuntu-latest', listRunners: () => [] };
  return { o, c: { positional: [], flags, cwd, env: {}, io: { out: (s) => (o.out += s), err: (s) => (o.err += s) }, deps: { gh, exec, createClient: () => ({ getApplicationId: async () => 'APP' }) } } };
};

test('doctor FAILs on a broken gitlink and tells you the exact fix', async () => {
  const { o, c } = ctxFor(makeRepo(), () => lsFiles('dokstage'));
  await doctor(c);
  assert.match(o.out, /FAIL.*gitlink|FAIL.*submodule/i);
  assert.match(o.out, /git rm --cached -- dokstage/);
});

test('doctor is quiet about gitlinks when there are none', async () => {
  const { o, c } = ctxFor(makeRepo(), () => lsFiles());
  await doctor(c);
  assert.doesNotMatch(o.out, /FAIL.*(gitlink|submodule)/i);
});

test('init warns (but continues) when the repo has a broken gitlink', async () => {
  const cwd = makeRepo({ 'package.json': '{}' });
  const { o, c } = ctxFor(cwd, () => lsFiles('dokstage'), { yes: true });
  c.env = { DOKPLOY_URL: 'https://d', DOKPLOY_API_KEY: 'k', DOKPLOY_PROJECT: 'p', DOKPLOY_APP: 'a', HEALTH_URL: 'https://h' };
  c.deps.gh.setSecret = () => {};
  c.deps.gh.setVariable = () => {};
  c.deps.gh.deleteVariable = () => {};
  assert.equal(await init(c), 0, o.err);
  assert.match(o.err, /git rm --cached -- dokstage/);
});

test('gitlinkFix quotes paths so the suggested command is safe to copy', async () => {
  const { gitlinkFix } = await import('../src/lib/git.js');
  assert.equal(gitlinkFix(['dokstage']), 'git rm --cached -- dokstage');
  assert.equal(gitlinkFix(['my dir', "o'brien", '-rf']), "git rm --cached -- 'my dir' && git rm --cached -- 'o'\\''brien' && git rm --cached -- '-rf'");
});

test('a failing git is flagged on the result so callers can say "could not check"', () => {
  const r = findBrokenGitlinks(makeRepo(), () => ({ status: 128, stdout: '', stderr: 'dubious ownership' }));
  assert.deepEqual([...r], []);
  assert.equal(r.failed, true);
  assert.equal(findBrokenGitlinks(makeRepo(), () => lsFiles()).failed, false);
});
