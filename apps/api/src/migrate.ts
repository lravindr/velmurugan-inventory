import { pool } from './db.js';
import { runMigrations } from './migrations.js';

for (const file of await runMigrations(pool)) console.log(`applied ${file}`);
await pool.end();
