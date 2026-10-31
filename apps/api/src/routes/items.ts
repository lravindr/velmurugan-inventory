import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, notFound, one, pool, rows } from '../db.js';
import { can, requireCap } from '../auth.js';

const upper = (s: string) => s.toUpperCase();

const itemBody = z.object({
  manufacturer_id: z.number().int(),
  name: z.string().trim().min(1),
  unit: z.string().trim().min(1).default('BOX').transform(upper),
  content: z.string().trim().default('').transform(upper),
  item_group: z.string().trim().default(''),
  min_stock: z.number().int().min(0).nullable().default(null),
  active: z.boolean().default(true),
});

const money = z.number().positive().multipleOf(0.01);

/** Rule 20a: R1 >= R2 >= R3. Returns a message when the order is wrong. */
export function rateOrderError(r1: number, r2: number, r3: number): string | null {
  if (r1 < r2) return `R1 (${r1}) must be at least R2 (${r2})`;
  if (r2 < r3) return `R2 (${r2}) must be at least R3 (${r3})`;
  return null;
}

export async function itemRoutes(app: FastifyInstance) {
  app.get('/manufacturers', async (req) => {
    requireCap(req, 'items.view');
    return rows(pool, `SELECT m.id, m.name, m.active,
                              (SELECT count(*) FROM item i WHERE i.manufacturer_id = m.id AND i.active)::int AS item_count
                         FROM manufacturer m ORDER BY m.name`);
  });

  app.post('/manufacturers', async (req) => {
    requireCap(req, 'items.manage');
    const b = z.object({ name: z.string().trim().min(1).transform(upper) }).parse(req.body);
    const m = await one(pool, 'INSERT INTO manufacturer (name) VALUES ($1) RETURNING id', [b.name]);
    await audit(pool, req.user.id, 'CREATE', 'manufacturer', m.id, b);
    return m;
  });

  app.put('/manufacturers/:id', async (req) => {
    requireCap(req, 'items.manage');
    const id = Number((req.params as any).id);
    const b = z.object({ name: z.string().trim().min(1).transform(upper), active: z.boolean() }).parse(req.body);
    const m = await one(pool, 'UPDATE manufacturer SET name = $2, active = $3 WHERE id = $1 RETURNING id', [id, b.name, b.active]);
    if (!m) throw notFound('Manufacturer');
    await audit(pool, req.user.id, 'UPDATE', 'manufacturer', id, b);
    return m;
  });

  app.get('/items', async (req) => {
    requireCap(req, 'items.view');
    const q = z.object({
      manufacturer_id: z.coerce.number().int().optional(),
      q: z.string().trim().optional(),
      include_inactive: z.coerce.boolean().optional(),
    }).parse(req.query);
    const showRates = can(req, 'rates.view');
    return rows(pool, `
      SELECT i.id, i.manufacturer_id, m.name AS manufacturer, i.name, i.unit, i.content, i.item_group,
             i.min_stock, i.active,
             coalesce(json_agg(json_build_object('id', s.id, 'mrp', s.mrp,
                        'r1', CASE WHEN $4 THEN s.r1 END, 'r2', CASE WHEN $4 THEN s.r2 END,
                        'r3', CASE WHEN $4 THEN s.r3 END, 'rated', s.r1 IS NOT NULL)
                      ORDER BY s.mrp) FILTER (WHERE s.id IS NOT NULL), '[]') AS skus
        FROM item i JOIN manufacturer m ON m.id = i.manufacturer_id
        LEFT JOIN sku s ON s.item_id = i.id
       WHERE ($1::int IS NULL OR i.manufacturer_id = $1)
         AND ($2::text IS NULL OR i.name ILIKE '%' || $2 || '%')
         AND ($3 OR i.active)
       GROUP BY i.id, m.name
       ORDER BY m.name, i.name
       LIMIT 3000`,
      [q.manufacturer_id ?? null, q.q || null, q.include_inactive ?? false, showRates]);
  });

  app.post('/items', async (req) => {
    requireCap(req, 'items.manage');
    const b = itemBody.parse(req.body);
    const i = await one(pool,
      `INSERT INTO item (manufacturer_id, name, unit, content, item_group, min_stock, active)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [b.manufacturer_id, b.name, b.unit, b.content, b.item_group, b.min_stock, b.active]);
    await audit(pool, req.user.id, 'CREATE', 'item', i.id, b);
    return i;
  });

  app.put('/items/:id', async (req) => {
    requireCap(req, 'items.manage');
    const id = Number((req.params as any).id);
    const b = itemBody.parse(req.body);
    const i = await one(pool,
      `UPDATE item SET manufacturer_id = $2, name = $3, unit = $4, content = $5, item_group = $6,
              min_stock = $7, active = $8 WHERE id = $1 RETURNING id`,
      [id, b.manufacturer_id, b.name, b.unit, b.content, b.item_group, b.min_stock, b.active]);
    if (!i) throw notFound('Item');
    await audit(pool, req.user.id, 'UPDATE', 'item', id, b);
    return i;
  });

  // Rate Update: every SKU (item + MRP) with its rates and current stock. Unrated first (R20).
  app.get('/rates', async (req) => {
    requireCap(req, 'rates.view');
    const q = z.object({
      pending: z.coerce.boolean().optional(),
      manufacturer_id: z.coerce.number().int().optional(),
      q: z.string().trim().optional(),
    }).parse(req.query);
    return rows(pool, `
      SELECT s.id, s.mrp, s.r1, s.r2, s.r3, s.rates_set_at, u.full_name AS rates_set_by,
             i.id AS item_id, i.name AS item, i.unit, i.content, m.name AS manufacturer,
             st.physical_qty, st.reserved_qty, st.physical_qty - st.reserved_qty AS available_qty
        FROM sku s JOIN item i ON i.id = s.item_id JOIN manufacturer m ON m.id = i.manufacturer_id
        JOIN sku_stock st ON st.sku_id = s.id
        LEFT JOIN app_user u ON u.id = s.rates_set_by
       WHERE ($1::boolean IS NOT TRUE OR s.r1 IS NULL)
         AND ($2::int IS NULL OR i.manufacturer_id = $2)
         AND ($3::text IS NULL OR i.name ILIKE '%' || $3 || '%')
       ORDER BY (s.r1 IS NULL) DESC, m.name, i.name, s.mrp
       LIMIT 3000`,
      [q.pending ?? null, q.manufacturer_id ?? null, q.q || null]);
  });

  // Setting R1/R2/R3 makes the SKU orderable; affects only orders submitted afterwards (R21).
  app.put('/skus/:id/rates', async (req) => {
    requireCap(req, 'rates.manage');
    const id = Number((req.params as any).id);
    const b = z.object({ r1: money, r2: money, r3: money }).parse(req.body);
    const orderError = rateOrderError(b.r1, b.r2, b.r3);
    if (orderError) throw new HttpError(400, orderError);
    const sku = await one(pool, 'SELECT mrp, r1, r2, r3 FROM sku WHERE id = $1', [id]);
    if (!sku) throw notFound('SKU');
    // No comparison with MRP: rates are per box, MRP is per piece.
    await pool.query(
      'UPDATE sku SET r1 = $2, r2 = $3, r3 = $4, rates_set_at = now(), rates_set_by = $5 WHERE id = $1',
      [id, b.r1, b.r2, b.r3, req.user.id]);
    await audit(pool, req.user.id, 'SET_RATES', 'sku', id, { before: { r1: sku.r1, r2: sku.r2, r3: sku.r3 }, after: b });
    return { ok: true };
  });

  // An admin can pre-create an MRP for an item before stock arrives.
  app.post('/skus', async (req) => {
    requireCap(req, 'items.manage');
    const b = z.object({ item_id: z.number().int(), mrp: money }).parse(req.body);
    const exists = await one(pool, 'SELECT id FROM sku WHERE item_id = $1 AND mrp = $2', [b.item_id, b.mrp]);
    if (exists) throw new HttpError(409, 'This MRP already exists for the item');
    const s = await one(pool, 'INSERT INTO sku (item_id, mrp) VALUES ($1, $2) RETURNING id', [b.item_id, b.mrp]);
    await audit(pool, req.user.id, 'CREATE', 'sku', s.id, b);
    return s;
  });
}
