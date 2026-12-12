import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, notFound, one, pool, rows, tx } from '../db.js';
import { can, requireCap } from '../auth.js';

const nameBody = z.object({ name: z.string().trim().min(1).transform((s) => s.toUpperCase()), active: z.boolean().default(true) });

export const storeBody = z.object({
  name: z.string().trim().min(1).transform((s) => s.toUpperCase()),
  address: z.string().trim().default(''),
  pin: z.string().trim().regex(/^(\d{6})?$/, 'must be 6 digits').default(''),
  area_id: z.number().int(),
  mobile: z.string().trim().default(''),
  gstin: z.string().trim().default('').transform((s) => s.toUpperCase()),
  rate_tier: z.number().int().min(1).max(3),
  distance: z.enum(['NEAR', 'FAR']),
});

export async function storeRoutes(app: FastifyInstance) {
  app.get('/districts', async (req) => {
    requireCap(req, 'stores.view');
    return rows(pool, `
      SELECT d.id, d.name, d.active,
             (SELECT count(*) FROM store s WHERE s.district_id = d.id AND s.active)::int AS store_count,
             coalesce(json_agg(json_build_object('id', a.id, 'name', a.name, 'active', a.active,
                        'store_count', (SELECT count(*) FROM store s WHERE s.area_id = a.id AND s.active))
                      ORDER BY a.name) FILTER (WHERE a.id IS NOT NULL), '[]') AS areas
        FROM district d LEFT JOIN area a ON a.district_id = d.id
       GROUP BY d.id ORDER BY d.name`);
  });

  // A rep adding a store in a district that isn't listed can add the district too (R41).
  app.post('/districts', async (req) => {
    requireCap(req, 'stores.manage', 'stores.add');
    const b = nameBody.parse(req.body);
    const d = await one(pool, 'INSERT INTO district (name, active) VALUES ($1, $2) RETURNING id', [b.name, b.active]);
    await audit(pool, req.user.id, 'CREATE', 'district', d.id, b);
    return d;
  });

  app.put('/districts/:id', async (req) => {
    requireCap(req, 'stores.manage');
    const id = Number((req.params as any).id);
    const b = nameBody.parse(req.body);
    const d = await one(pool, 'UPDATE district SET name = $2, active = $3 WHERE id = $1 RETURNING id', [id, b.name, b.active]);
    if (!d) throw notFound('District');
    await audit(pool, req.user.id, 'UPDATE', 'district', id, b);
    return d;
  });

  // A rep adding a store can add its area too, if it isn't listed yet (R41).
  app.post('/areas', async (req) => {
    requireCap(req, 'stores.manage', 'stores.add');
    const b = nameBody.extend({ district_id: z.number().int() }).parse(req.body);
    const a = await one(pool, 'INSERT INTO area (district_id, name, active) VALUES ($1, $2, $3) RETURNING id',
      [b.district_id, b.name, b.active]);
    await audit(pool, req.user.id, 'CREATE', 'area', a.id, b);
    return a;
  });

  app.put('/areas/:id', async (req) => {
    requireCap(req, 'stores.manage');
    const id = Number((req.params as any).id);
    const b = nameBody.parse(req.body);
    const a = await one(pool, 'UPDATE area SET name = $2, active = $3 WHERE id = $1 RETURNING id', [id, b.name, b.active]);
    if (!a) throw notFound('Area');
    await audit(pool, req.user.id, 'UPDATE', 'area', id, b);
    return a;
  });

  app.get('/stores', async (req) => {
    requireCap(req, 'stores.view');
    const q = z.object({
      district_id: z.coerce.number().int().optional(),
      area_id: z.coerce.number().int().optional(),
      q: z.string().trim().optional(),
    }).parse(req.query);
    return rows(pool, `
      SELECT s.*, d.name AS district, a.name AS area
        FROM store s JOIN district d ON d.id = s.district_id JOIN area a ON a.id = s.area_id
       WHERE ($1::int IS NULL OR s.district_id = $1)
         AND ($2::int IS NULL OR s.area_id = $2)
         AND ($3::text IS NULL OR s.name ILIKE '%' || $3 || '%' OR a.name ILIKE '%' || $3 || '%' OR s.mobile LIKE '%' || $3 || '%')
         AND s.active   -- archived stores are never shown (R41a)
       ORDER BY d.name, a.name, s.name
       LIMIT 2000`,
      [q.district_id ?? null, q.area_id ?? null, q.q || null]);
  });

  async function districtOf(areaId: number): Promise<number> {
    const a = await one(pool, 'SELECT district_id FROM area WHERE id = $1', [areaId]);
    if (!a) throw new HttpError(400, 'Area not found');
    return a.district_id;
  }

  // Admins and Sales Reps add stores (R41). A rep's new store pays R1, the full rate: only an Admin can lower its tier.
  app.post('/stores', async (req) => {
    requireCap(req, 'stores.manage', 'stores.add');
    const s = storeBody.parse(req.body);
    if (!can(req, 'stores.manage')) s.rate_tier = 1;
    const created = await one(pool,
      `INSERT INTO store (name, address, pin, district_id, area_id, mobile, gstin, rate_tier, distance)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
      [s.name, s.address, s.pin, await districtOf(s.area_id), s.area_id, s.mobile, s.gstin, s.rate_tier, s.distance]);
    await audit(pool, req.user.id, 'CREATE', 'store', created.id, s);
    return created;
  });

  app.put('/stores/:id', async (req) => {
    requireCap(req, 'stores.manage');
    const id = Number((req.params as any).id);
    const s = storeBody.parse(req.body);
    const updated = await one(pool,
      `UPDATE store SET name = $2, address = $3, pin = $4, district_id = $5, area_id = $6,
              mobile = $7, gstin = $8, rate_tier = $9, distance = $10
        WHERE id = $1 RETURNING id`,
      [id, s.name, s.address, s.pin, await districtOf(s.area_id), s.area_id, s.mobile, s.gstin, s.rate_tier, s.distance]);
    if (!updated) throw notFound('Store');
    await audit(pool, req.user.id, 'UPDATE', 'store', id, s);
    return updated;
  });

  /**
   * Archive a store (R41a): closed, not ordering, or another reason. Refused while it has submitted orders still
   * waiting for a truck (cancel or deliver them first); its unsubmitted drafts are cancelled. History stays.
   */
  app.post('/stores/:id/archive', async (req) => {
    requireCap(req, 'stores.manage');
    const id = Number((req.params as any).id);
    const b = z.object({ reason: z.enum(['CLOSED', 'NOT_ORDERING', 'OTHER']), note: z.string().trim().max(300).default('') })
      .refine((x) => x.reason !== 'OTHER' || x.note, { message: 'Say why the store is being archived', path: ['note'] })
      .parse(req.body);
    return tx(async (c) => {
      const store = await one(c, 'SELECT id, name, active FROM store WHERE id = $1 FOR UPDATE', [id]);
      if (!store) throw notFound('Store');
      if (!store.active) throw new HttpError(409, `${store.name} is already archived`);
      const open = await rows(c, "SELECT order_no FROM sales_order WHERE store_id = $1 AND status = 'SUBMITTED' ORDER BY id", [id]);
      if (open.length) {
        throw new HttpError(409, `${store.name} has ${open.length} order(s) waiting for a truck (${open.map((o) => o.order_no).join(', ')}). Cancel or deliver them first.`);
      }
      const returns = await rows(c, "SELECT id FROM credit_note WHERE store_id = $1 AND status = 'RECORDED'", [id]);
      if (returns.length) throw new HttpError(409, `${store.name} has ${returns.length} return(s) waiting to be received. Receive or cancel them first.`);
      const drafts = await rows(c, "UPDATE sales_order SET status = 'CANCELLED' WHERE store_id = $1 AND status = 'DRAFT' RETURNING id", [id]);
      await c.query(`UPDATE store SET active = false, archived_reason = $2, archive_note = $3, archived_at = now(), archived_by = $4 WHERE id = $1`,
        [id, b.reason, b.note, req.user.id]);
      await audit(c, req.user.id, 'ARCHIVE', 'store', id, { ...b, drafts_cancelled: drafts.length });
      return { archived: true, drafts_cancelled: drafts.length };
    });
  });

  // Bring an archived store back (archived by mistake, or it reopened). No screen offers this — archived stores are
  // hidden everywhere — so it is a Super Admin-only safety valve, used on request.
  app.post('/stores/:id/restore', async (req) => {
    requireCap(req, 'users.manage');
    const id = Number((req.params as any).id);
    const r = await one(pool, `UPDATE store SET active = true, archived_reason = NULL, archive_note = '', archived_at = NULL, archived_by = NULL
                                WHERE id = $1 AND NOT active RETURNING id`, [id]);
    if (!r) throw new HttpError(409, 'That store is not archived');
    await audit(pool, req.user.id, 'RESTORE', 'store', id);
    return { restored: true };
  });
}
