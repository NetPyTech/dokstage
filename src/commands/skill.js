import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// .agents/skills is read by most coding agents (Codex, Cursor, Copilot, Gemini CLI, OpenCode ...); Claude Code reads only .claude/skills.
export const SKILL_DIRS = ['.agents/skills', '.claude/skills'];

export default async function skill({ io, deps = {} }) {
  const content = readFileSync(new URL('../../skills/dokstage/SKILL.md', import.meta.url), 'utf8');
  const home = deps.home ?? homedir();
  let failed = false;
  const dests = SKILL_DIRS.map((dir) => join(home, dir, 'dokstage', 'SKILL.md'));
  // read every target before writing any: one can be a symlink to the other, and must still report `updated`
  const befores = dests.map((dest) => {
    try {
      return existsSync(dest) ? readFileSync(dest, 'utf8') : null;
    } catch (e) {
      return e;
    }
  });
  for (const [i, dest] of dests.entries()) {
    // one unwritable folder must not stop the install into the other agents' folder
    try {
      const before = befores[i];
      if (before instanceof Error) throw before;
      if (before === content) {
        io.out(`already up to date ${dest}\n`);
        continue;
      }
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, content);
      io.out(`${before === null ? 'installed' : 'updated'} ${dest}\n`);
    } catch (e) {
      io.err(`could not install ${dest}: ${e.message}\n`);
      failed = true;
    }
  }
  io.out('ask your coding agent to set up Dokstage (Kiro: copy it to .kiro/skills/dokstage/SKILL.md)\n');
  return failed ? 1 : 0;
}
