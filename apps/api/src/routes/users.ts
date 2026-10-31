import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, notFound, one, pool, rows } from '../db.js';
import { requireCap } from '../auth.js';

const userBody = z.object({
  full_name: z.string().trim().min(1),
  username: z.string().trim().min(1).nullable().optional(),
  phone: z.string().trim().regex(/^\d{10}$/, 'must be 10 digits').nullable().optional(),
  role: z.enum(['SUPER_ADMIN', 'SALES_ADMIN', 'EMPLOYEE']),
  is_sales_rep: z.boolean().default(false),
  is_warehouse: z.boolean().default(false),
  active: z.boolean().default(true),
  password: z.string().min(6).optional(),
});

type UserBody = z.infer<typeof userBody>;

// Reps sign in by phone OTP (R39); everyone else needs a username and password.
function validate(u: UserBody, isNew: boolean) {
  if (u.role === 'EMPLOYEE' && !u.is_sales_rep && !u.is_warehouse) {
    throw new HttpError(400, 'An employee must be a Sales Rep, Warehouse, or both');
  }
  const repOnly = u.role === 'EMPLOYEE' && u.is_sales_rep && !u.is_warehouse;
  if (u.is_sales_rep && !u.phone) throw new HttpError(400, 'Sales reps need a 10-digit phone number for OTP login');
  if (!repOnly && !u.username) throw new HttpError(400, 'Username is required');
  if (!repOnly && isNew && !u.password) throw new HttpError(400, 'Password is required (at least 6 characters)');
}

export async function userRoutes(app: FastifyInstance) {
  app.get('/users', async (req) => {
    requireCap(req, 'users.manage');
    return rows(pool, `SELECT id, full_name, username, phone, role, is_sales_rep, is_warehouse, active, created_at
                         FROM app_user ORDER BY active DESC, role, full_name`);
  });

  app.post('/users', async (req) => {
    requireCap(req, 'users.manage');
    const u = userBody.parse(req.body);
    validate(u, true);
    const created = await one(pool,
      `INSERT INTO app_user (full_name, username, phone, password_hash, role, is_sales_rep, is_warehouse, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [u.full_name, u.username || null, u.phone || null, u.password ? bcrypt.hashSync(u.password, 10) : null,
       u.role, u.is_sales_rep, u.is_warehouse, u.active]);
    await audit(pool, req.user.id, 'CREATE', 'user', created.id, { ...u, password: undefined });
    return created;
  });

  app.put('/users/:id', async (req) => {
    requireCap(req, 'users.manage');
    const id = Number((req.params as any).id);
    const u = userBody.parse(req.body);
    validate(u, false);
    if (id === req.user.id && (!u.active || u.role !== 'SUPER_ADMIN')) {
      throw new HttpError(400, 'You cannot deactivate yourself or remove your own Super Admin role');
    }
    const updated = await one(pool,
      `UPDATE app_user SET full_name = $2, username = $3, phone = $4, role = $5, is_sales_rep = $6,
              is_warehouse = $7, active = $8,
              password_hash = coalesce($9, password_hash)
        WHERE id = $1 RETURNING id`,
      [id, u.full_name, u.username || null, u.phone || null, u.role, u.is_sales_rep, u.is_warehouse, u.active,
       u.password ? bcrypt.hashSync(u.password, 10) : null]);
    if (!updated) throw notFound('User');
    if (!u.active) await pool.query('DELETE FROM user_session WHERE user_id = $1', [id]);
    await audit(pool, req.user.id, 'UPDATE', 'user', id, { ...u, password: u.password ? '(changed)' : undefined });
    return updated;
  });
}
