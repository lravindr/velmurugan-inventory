import { pool } from './db.js';

// Wipes ALL data and schema. Run `npm run db:migrate && npm run db:seed` afterwards.
if (!process.argv.includes('--yes')) {
  console.error('This deletes every record. Re-run with --yes to confirm.');
  process.exit(1);
}
await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
console.log('database emptied');
await pool.end();
