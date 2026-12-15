import { Writable } from 'node:stream';
import { createInterface } from 'node:readline';

// One readline for the whole session: lines that arrive together (piped input, a multi-line paste) are queued
// instead of being lost when a per-question interface closes, and end of input answers with the default.
export function createPrompter({
  input = process.stdin,
  output = process.stdout,
  terminal = Boolean(input.isTTY), // raw mode and hidden secrets need a real keyboard on STDIN; stdout may be redirected
  // Ctrl+C (or Ctrl+D) at an interactive prompt must stop the command, never answer the rest with defaults
  onAbort = () => {
    output.write('\n');
    process.exit(130);
  },
} = {}) {
  let muted = false;
  let started = false;
  let closed = false;
  let aborted = false;
  const abort = () => {
    if (aborted) return;
    aborted = true;
    onAbort();
  };
  const queue = [];
  const waiters = [];
  const start = () => {
    if (started) return;
    started = true;
    // the sink lets us stop readline from echoing what is typed for secrets
    const sink = new Writable({
      write(chunk, enc, cb) {
        if (!muted) output.write(chunk, enc);
        cb();
      },
    });
    const rl = createInterface({ input, output: sink, terminal });
    rl.on('line', (line) => (waiters.length ? waiters.shift()(line) : queue.push(line)));
    rl.on('close', () => {
      closed = true;
      if (terminal) return abort(); // interactive: the person left (Ctrl+C and Ctrl+D both close readline when nothing listens for SIGINT)
      for (const w of waiters.splice(0)) w(null); // piped input ended: answer with defaults
    });
  };
  const nextLine = () => {
    if (queue.length) return Promise.resolve(queue.shift());
    if (closed) return Promise.resolve(null);
    return new Promise((resolve) => waiters.push(resolve));
  };
  return async function prompt(question, { default: def, secret } = {}) {
    start();
    const hint = def ? (secret ? ' [hidden default]' : ` [${def}]`) : '';
    output.write(`${question}${hint}: `);
    if (secret) muted = true;
    const line = await nextLine();
    muted = false;
    if (secret) output.write('\n');
    return String(line ?? '').trim() || def || '';
  };
}
