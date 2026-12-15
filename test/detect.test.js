import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRepo } from './helpers.js';
import { detectTestCommand, detectMigrationTool } from '../src/lib/detect.js';

const table = [
  ['prisma/schema.prisma', 'prisma', 'npx prisma migrate deploy'],
  ['alembic.ini', 'alembic', 'alembic upgrade head'],
  ['manage.py', 'django', 'python manage.py migrate'],
  ['knexfile.js', 'knex', 'npx knex migrate:latest'],
  ['drizzle.config.ts', 'drizzle', 'npx drizzle-kit migrate'],
];

for (const [file, tool, command] of table) {
  test(`detectMigrationTool finds ${tool} from ${file}`, () => {
    const dir = makeRepo({ [file]: '' });
    assert.deepEqual(detectMigrationTool(dir), { tool, command, evidence: file });
  });
}

test('detectMigrationTool returns null for an empty repo', () => {
  assert.equal(detectMigrationTool(makeRepo()), null);
});

test('detectTestCommand reads package.json scripts.test and pytest markers', () => {
  assert.equal(detectTestCommand(makeRepo({ 'package.json': '{"scripts":{"test":"node --test"}}' })), 'npm test');
  assert.equal(detectTestCommand(makeRepo({ 'pytest.ini': '' })), 'pytest');
  assert.equal(detectTestCommand(makeRepo({ 'pyproject.toml': '[tool.pytest.ini_options]' })), 'pytest');
  assert.equal(detectTestCommand(makeRepo({ 'package.json': '{}' })), null);
});
