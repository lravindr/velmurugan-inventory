import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, pool, rows, tx } from '../db.js';
import { requireCap } from '../auth.js';

const NUMERIC_KEYS = new Set(['near_expiry_days', 'stale_order_days']);

export async function settingRoutes(app: FastifyInstance) {
  app.get('/settings', async () => {
    const list = await rows<{ key: string; value: string }>(pool, 'SELECT key, value FROM setting');
    return Object.fromEntries(list.map((s) => [s.key, s.value]));
  });

  app.put('/settings', async (req) => {
    requireCap(req, 'settings.manage');
    const body = z.record(z.string(), z.string()).parse(req.body);
    const known = new Set((await rows(pool, 'SELECT key FROM setting')).map((s) => s.key));
    for (const [key, value] of Object.entries(body)) {
      if (!known.has(key)) throw new HttpError(400, `Unknown setting "${key}"`);
      if (NUMERIC_KEYS.has(key) && !/^\d+$/.test(value)) throw new HttpError(400, `${key} must be a whole number`);
    }
    await tx(async (c) => {
      for (const [key, value] of Object.entries(body)) {
        await c.query('UPDATE setting SET value = $2 WHERE key = $1', [key, value.trim()]);
      }
      await audit(c, req.user.id, 'UPDATE', 'setting', null, body);
    });
    return { ok: true };
  });
}
