import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const has = (dir, f) => existsSync(join(dir, f));
const read = (dir, f) => (has(dir, f) ? readFileSync(join(dir, f), 'utf8') : '');

export function detectTestCommand(dir) {
  try {
    if (JSON.parse(read(dir, 'package.json') || '{}').scripts?.test) return 'npm test';
  } catch {
    // unreadable package.json: fall through to python markers
  }
  // a tests/ folder alone only means pytest when this is not a Node project
  const node = has(dir, 'package.json');
  if (has(dir, 'pytest.ini') || has(dir, 'conftest.py') || (has(dir, 'tests') && !node) || /pytest/.test(read(dir, 'pyproject.toml'))) return 'pytest';
  return null;
}

const MIGRATIONS = [
  { tool: 'prisma', command: 'npx prisma migrate deploy', match: (d) => (has(d, 'prisma/schema.prisma') ? 'prisma/schema.prisma' : null) },
  { tool: 'alembic', command: 'alembic upgrade head', match: (d) => (has(d, 'alembic.ini') ? 'alembic.ini' : null) },
  { tool: 'django', command: 'python manage.py migrate', match: (d) => (has(d, 'manage.py') ? 'manage.py' : null) },
  { tool: 'knex', command: 'npx knex migrate:latest', match: (d) => readdirSync(d).find((f) => f.startsWith('knexfile.')) ?? null },
  { tool: 'drizzle', command: 'npx drizzle-kit migrate', match: (d) => readdirSync(d).find((f) => f.startsWith('drizzle.config.')) ?? null },
];

export function detectMigrationTool(dir) {
  for (const { tool, command, match } of MIGRATIONS) {
    const evidence = match(dir);
    if (evidence) return { tool, command, evidence };
  }
  return null;
}
