import { spawnSync } from 'node:child_process';

// Runs a command without a shell (argv array), with a timeout and a generous output limit.
export function defaultExec(cmd, args, { input, cwd } = {}) {
  const r = spawnSync(cmd, args, { input, cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.error ? 127 : (r.status ?? 1), stdout: r.stdout ?? '', stderr: r.stderr || (r.error ? r.error.message : '') };
}
