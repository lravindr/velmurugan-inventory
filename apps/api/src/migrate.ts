import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool, tx } from './db.js';

// Applies migrations/*.sql in name order, each once, each in its own transaction.
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

await pool.query('CREATE TABLE IF NOT EXISTS schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
const applied = new Set((await pool.query('SELECT name FROM schema_migration')).rows.map((r) => r.name));

for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
  if (applied.has(file)) continue;
  await tx(async (c) => {
    await c.query(fs.readFileSync(path.join(dir, file), 'utf8'));
    await c.query('INSERT INTO schema_migration (name) VALUES ($1)', [file]);
  });
  console.log(`applied ${file}`);
}
await pool.end();
