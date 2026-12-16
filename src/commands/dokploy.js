import { createClient as defaultCreateClient } from '../../templates/runtime/dokploy.mjs';
import { readDokployEnv } from '../lib/env.js';

const line = (a) => `${a.project}/${a.app}\t${a.applicationId}${a.environment ? `\t${a.environment}` : ''}\n`;

const USAGE = `usage: dokstage dokploy <command>

  apps                    list every project/application with its ID and environment
  find <text>             search applications by name
  id <project> <app> [environment]
                          print one application ID (use it as DOKPLOY_APPLICATION_ID);
                          the environment is required when the app exists in several
`;

export default async function dokploy({ positional, env, io, deps = {} }) {
  const [sub, ...args] = positional;
  const valid = sub === 'apps' || (sub === 'find' && args[0]) || (sub === 'id' && (args.length === 2 || args.length === 3));
  if (!valid) {
    io.err(USAGE);
    return 2;
  }
  let client;
  try {
    client = (deps.createClient ?? defaultCreateClient)(readDokployEnv(env));
  } catch (e) {
    // the "set them first" hint only fits the missing-variable error, not an invalid DOKPLOY_URL
    const hint = e.message.startsWith('Missing environment variable')
      ? `Set them first, for example:
  export DOKPLOY_URL=https://dokploy.example.com
  export DOKPLOY_API_KEY=...   # Dokploy > Settings > Profile > API/CLI
`
      : '';
    io.err(`${e.message}\n${hint}`);
    return 1;
  }
  try {
    if (sub === 'apps') {
      for (const a of await client.listApps()) io.out(line(a));
      return 0;
    }
    if (sub === 'find' && args[0]) {
      for (const a of await client.findApps(args[0])) io.out(line(a));
      return 0;
    }
    if (sub === 'id' && (args.length === 2 || args.length === 3)) {
      const id = await client.getApplicationId(args[0], args[1], args[2]);
      if (!id) {
        io.err(`Application not found: ${args.join('/')}\n`);
        return 1;
      }
      io.out(`${id}\n`);
      return 0;
    }
  } catch (e) {
    io.err(`${e.message}\n`);
    return 1;
  }
  io.err(USAGE);
  return 2;
}
