import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, one, pool } from '../db.js';
import { MOBILE_SESSION_HOURS, SESSION_COOKIE, SESSION_HOURS, capsFor, sessionId } from '../auth.js';

export async function publicAuthRoutes(app: FastifyInstance) {
  app.post('/auth/login', async (req, reply) => {
    const { username, password, mobile } = z.object({
      username: z.string().trim().min(1), password: z.string().min(1), mobile: z.boolean().optional(),
    }).parse(req.body);
    const user = await one(pool,
      'SELECT id, password_hash, active, is_sales_rep, is_warehouse, role FROM app_user WHERE lower(username) = lower($1)', [username]);
    // Sales-rep-only users sign in with phone OTP (Milestone 2), so they have no password.
    if (!user || !user.active || !user.password_hash || !bcrypt.compareSync(password, user.password_hash)) {
      throw new HttpError(401, 'Wrong username or password');
    }
    const sid = crypto.randomBytes(32).toString('hex');
    const hours = mobile ? MOBILE_SESSION_HOURS : SESSION_HOURS;
    await pool.query(
      `INSERT INTO user_session (id, user_id, expires_at) VALUES ($1, $2, now() + make_interval(hours => $3))`,
      [sid, user.id, hours]);
    await audit(pool, user.id, 'LOGIN', 'user', user.id, { mobile: !!mobile });
    // The Android app keeps the token in secure storage; browsers get an httpOnly cookie only.
    if (mobile) return { ok: true, token: sid };
    reply.setCookie(SESSION_COOKIE, sid, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: hours * 3600 });
    return { ok: true };
  });

  app.post('/auth/logout', async (req, reply) => {
    const sid = sessionId(req);
    if (sid) await pool.query('DELETE FROM user_session WHERE id = $1', [sid]);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
}

export async function authRoutes(app: FastifyInstance) {
  app.get('/auth/me', async (req) => ({ user: req.user, caps: capsFor(req.user) }));

  app.post('/auth/password', async (req) => {
    const { current, next } = z.object({ current: z.string(), next: z.string().min(6) }).parse(req.body);
    const u = await one(pool, 'SELECT password_hash FROM app_user WHERE id = $1', [req.user.id]);
    if (!u?.password_hash || !bcrypt.compareSync(current, u.password_hash)) throw new HttpError(400, 'Current password is wrong');
    await pool.query('UPDATE app_user SET password_hash = $1 WHERE id = $2', [bcrypt.hashSync(next, 10), req.user.id]);
    await audit(pool, req.user.id, 'CHANGE_PASSWORD', 'user', req.user.id);
    return { ok: true };
  });
}
