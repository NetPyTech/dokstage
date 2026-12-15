import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Per-run state lives in the runner's temp dir, never in the repository workspace.
export const stateDir = (env = process.env) => join(env.RUNNER_TEMP || tmpdir(), 'dokstage');
