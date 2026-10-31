import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, notFound, one, pool, rows } from '../db.js';
import { requireCap } from '../auth.js';

const nameBody = z.object({ name: z.string().trim().min(1).transform((s) => s.toUpperCase()), active: z.boolean().default(true) });

export const storeBody = z.object({
  name: z.string().trim().min(1).transform((s) => s.toUpperCase()),
  address: z.string().trim().default(''),
  place: z.string().trim().default('').transform((s) => s.toUpperCase()),
  pin: z.string().trim().regex(/^(\d{6})?$/, 'must be 6 digits').default(''),
  area_id: z.number().int(),
  mobile: z.string().trim().default(''),
  gstin: z.string().trim().default('').transform((s) => s.toUpperCase()),
  rate_tier: z.number().int().min(1).max(3),
  distance: z.enum(['NEAR', 'FAR']),
  active: z.boolean().default(true),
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

  app.post('/districts', async (req) => {
    requireCap(req, 'stores.manage');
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

  app.post('/areas', async (req) => {
    requireCap(req, 'stores.manage');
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
      include_inactive: z.coerce.boolean().optional(),
    }).parse(req.query);
    return rows(pool, `
      SELECT s.*, d.name AS district, a.name AS area
        FROM store s JOIN district d ON d.id = s.district_id JOIN area a ON a.id = s.area_id
       WHERE ($1::int IS NULL OR s.district_id = $1)
         AND ($2::int IS NULL OR s.area_id = $2)
         AND ($3::text IS NULL OR s.name ILIKE '%' || $3 || '%' OR s.place ILIKE '%' || $3 || '%' OR s.mobile LIKE '%' || $3 || '%')
         AND ($4 OR s.active)
       ORDER BY d.name, a.name, s.name
       LIMIT 2000`,
      [q.district_id ?? null, q.area_id ?? null, q.q || null, q.include_inactive ?? false]);
  });

  async function districtOf(areaId: number): Promise<number> {
    const a = await one(pool, 'SELECT district_id FROM area WHERE id = $1', [areaId]);
    if (!a) throw new HttpError(400, 'Area not found');
    return a.district_id;
  }

  app.post('/stores', async (req) => {
    requireCap(req, 'stores.manage');
    const s = storeBody.parse(req.body);
    const created = await one(pool,
      `INSERT INTO store (name, address, place, pin, district_id, area_id, mobile, gstin, rate_tier, distance, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [s.name, s.address, s.place, s.pin, await districtOf(s.area_id), s.area_id, s.mobile, s.gstin,
       s.rate_tier, s.distance, s.active]);
    await audit(pool, req.user.id, 'CREATE', 'store', created.id, s);
    return created;
  });

  app.put('/stores/:id', async (req) => {
    requireCap(req, 'stores.manage');
    const id = Number((req.params as any).id);
    const s = storeBody.parse(req.body);
    const updated = await one(pool,
      `UPDATE store SET name = $2, address = $3, place = $4, pin = $5, district_id = $6, area_id = $7,
              mobile = $8, gstin = $9, rate_tier = $10, distance = $11, active = $12
        WHERE id = $1 RETURNING id`,
      [id, s.name, s.address, s.place, s.pin, await districtOf(s.area_id), s.area_id, s.mobile, s.gstin,
       s.rate_tier, s.distance, s.active]);
    if (!updated) throw notFound('Store');
    await audit(pool, req.user.id, 'UPDATE', 'store', id, s);
    return updated;
  });
}
