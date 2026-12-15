export function readDokployEnv(env) {
  const missing = ['DOKPLOY_URL', 'DOKPLOY_API_KEY'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing environment variable(s): ${missing.join(', ')}`);
  return { baseUrl: env.DOKPLOY_URL, apiKey: env.DOKPLOY_API_KEY };
}
