import { readFileSync } from 'node:fs';
import { createPrompter } from './lib/prompt.js';
import { commands } from './commands/index.js';

const USAGE = `usage: dokstage <command> [options]

commands:
  init              install the staging pipeline into this repo
  add <name>        create a step file (test, migrate, seed, ...); --after=<where> to place it
  move <name>       change where a step runs; --after=<where>
  steps             show the whole pipeline with your steps in place
  doctor            check config, Dokploy access and runner
  upgrade           refresh workflow and runtime files; --force to downgrade to this CLI's version
  dokploy <apps|find|id>   look up Dokploy applications
  skill             install the dokstage skill for your coding agents
`;

// Flags each command understands; anything else is rejected so a typo like --dryrun never runs a real init.
const FLAGS = {
  init: ['yes', 'dry-run', 'force', 'skip-github', 'skip-runner-check'],
  add: ['after'],
  move: ['after'],
  steps: [],
  doctor: ['on-runner', 'skip-runner-check'],
  upgrade: ['force'],
  dokploy: [],
  skill: [],
};

// Most positional arguments each command takes (a typo such as `dokstage init staging` must not run a real init).
// dokploy depends on its sub-command: apps | find <text> | id <project> <app> [environment].
export function checkArity(command, positional) {
  const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);
  const max = own({ init: 0, steps: 0, doctor: 0, upgrade: 0, skill: 0, add: 1, move: 1 }, command) ?? own({ apps: 1, find: 2, id: 4 }, positional[0]);
  if (max === undefined) return null;
  const extra = positional.slice(max);
  if (!extra.length) return null;
  const hint = command === 'dokploy' && positional[0] === 'find' ? ' (find takes one search text: put it in quotes)' : '';
  return `unexpected argument${extra.length > 1 ? 's' : ''} for "${command}": ${extra.join(' ')}${hint}`;
}

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (const a of argv) {
    if (a.startsWith('--')) {
      const [k, ...rest] = a.slice(2).split('=');
      // defineProperty: a plain assignment to "__proto__" would set the prototype and the flag would vanish
      Object.defineProperty(flags, k, { value: rest.length ? rest.join('=') : true, enumerable: true, writable: true, configurable: true });
    } else if (/^-[A-Za-z]$/.test(a)) {
      flags[a] = true; // short flags keep their dash so they are reported as given (-y), never as --y
    } else positional.push(a);
  }
  const [command, ...args] = positional;
  return { command, positional: args, flags };
}

const defaultIo = {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  prompt: createPrompter(),
};

export async function main(argv, io = defaultIo, deps = {}) {
  const { command, positional, flags } = parseArgs(argv);
  if (flags.version) {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
    io.out(`${version}\n`);
    return 0;
  }
  if (flags.help || flags['-h']) {
    io.out(USAGE);
    return 0;
  }
  const run = Object.hasOwn(commands, command) ? commands[command] : null;
  if (!run) {
    io.err(USAGE);
    return 2;
  }
  const shown = (f) => (f.startsWith('-') ? f : `--${f}`);
  const unknown = Object.keys(flags).filter((f) => !FLAGS[command].includes(f));
  if (unknown.length) {
    const valid = FLAGS[command].map(shown).join(', ') || '(none)';
    io.err(`Unknown flag${unknown.length > 1 ? 's' : ''} for "${command}": ${unknown.map(shown).join(', ')}. Valid flags: ${valid}\n`);
    return 2;
  }
  const arity = checkArity(command, positional);
  if (arity) {
    const spaced = flags.after === true ? ` (write it as --after=${argv[argv.indexOf('--after') + 1]}, with the =)` : '';
    io.err(`${arity}${spaced}\n`);
    return 2;
  }
  // --after is the only flag that takes a value
  const valued = Object.entries(flags).filter(([k, v]) => v !== true && k !== 'after').map(([k]) => shown(k));
  if (valued.length) {
    io.err(`${valued.join(', ')} does not take a value (use it as a plain flag)\n`);
    return 2;
  }
  try {
    return await run({ positional, flags, cwd: process.cwd(), env: process.env, io, deps });
  } catch (e) {
    io.err(`dokstage: ${e.message}\n`);
    return 1;
  }
}
