import bcrypt from 'bcryptjs';
import { one, pool } from './db.js';

// Creates the first Super Admin if no users exist. Change the password after first login.
const existing = await one(pool, 'SELECT id FROM app_user LIMIT 1');
if (existing) {
  console.log('users already exist; nothing to seed');
} else {
  const password = process.env.ADMIN_PASSWORD ?? 'admin123';
  await pool.query(
    `INSERT INTO app_user (full_name, username, password_hash, role)
     VALUES ('Management', 'superadmin', $1, 'SUPER_ADMIN')`, [bcrypt.hashSync(password, 10)]);
  console.log(`created user "superadmin" with password "${password}"`);
}
await pool.end();
