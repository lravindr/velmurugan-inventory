import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, notFound, one, pool, rows, tx, type Db, queryFlag } from '../db.js';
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

const parseRates = (body: unknown) => {
  const b = z.object({ r1: money, r2: money, r3: money }).parse(body);
  const orderError = rateOrderError(b.r1, b.r2, b.r3);
  if (orderError) throw new HttpError(400, orderError);
  return b;
};

export async function setRates(c: Db, skuId: number, b: { r1: number; r2: number; r3: number }, userId: number) {
  const sku = await one(c, 'SELECT r1, r2, r3 FROM sku WHERE id = $1 FOR UPDATE', [skuId]);
  if (!sku) throw notFound('SKU');
  // No comparison with MRP: rates are per box, MRP is per piece.
  await c.query('UPDATE sku SET r1 = $2, r2 = $3, r3 = $4, rates_set_at = now(), rates_set_by = $5 WHERE id = $1',
    [skuId, b.r1, b.r2, b.r3, userId]);
  await audit(c, userId, 'SET_RATES', 'sku', skuId, { before: { r1: sku.r1, r2: sku.r2, r3: sku.r3 }, after: b });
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

  // Manufacturer names are fixed once created (they are on receipts, invoices and labels); only retire/restore.
  app.put('/manufacturers/:id', async (req) => {
    requireCap(req, 'items.manage');
    const id = Number((req.params as any).id);
    const b = z.object({ name: z.string().optional(), active: z.boolean() }).parse(req.body);
    const old = await one(pool, 'SELECT name FROM manufacturer WHERE id = $1', [id]);
    if (!old) throw notFound('Manufacturer');
    if (b.name !== undefined && b.name.trim().toUpperCase() !== old.name) throw new HttpError(400, "A manufacturer's name can't be changed");
    await pool.query('UPDATE manufacturer SET active = $2 WHERE id = $1', [id, b.active]);
    await audit(pool, req.user.id, 'UPDATE', 'manufacturer', id, { active: b.active });
    return { id };
  });

  app.get('/items', async (req) => {
    requireCap(req, 'items.view');
    const q = z.object({
      manufacturer_id: z.coerce.number().int().optional(),
      item_group: z.string().trim().optional(),
      q: z.string().trim().optional(),
      include_inactive: queryFlag.optional(),
      ungrouped: queryFlag.optional(),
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
         AND ($2::text IS NULL OR i.name ILIKE '%' || $2 || '%' OR i.item_group ILIKE '%' || $2 || '%')
         AND ($3 OR i.active)
         AND ($5::text IS NULL OR i.item_group = $5)
         AND ($6 IS NOT TRUE OR i.item_group = '')
       GROUP BY i.id, m.name
       ORDER BY m.name, i.name
       LIMIT 3000`,
      [q.manufacturer_id ?? null, q.q || null, q.include_inactive ?? false, showRates, q.item_group || null, q.ungrouped ?? false]);
  });

  // The choices for an item's two units on Receive and Items (rule 18): the ones in use, most used first, then common ones.
  app.get('/item-units', async (req) => {
    requireCap(req, 'items.view');
    const used = async (expr: string) => (await rows<{ u: string }>(pool, `
      SELECT u FROM (SELECT upper(trim(${expr})) AS u FROM item) x WHERE u <> '' GROUP BY u ORDER BY count(*) DESC, u`)).map((r) => r.u);
    const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])];
    return {
      packaging: merge(await used('unit'), ['BOX', 'CASE', 'BAG', 'BUNDLE', 'TRAY']),
      pack: merge(await used(`regexp_replace(content, '^[0-9.]+\\s*', '')`), ['PAK', 'PCS', 'JAR', 'CAN', 'BOT', 'BAG', 'KG', 'G', 'L', 'ML']),
    };
  });

  // Groups bundle related items (e.g. 4KIDS › Double Egg) so screens can offer them as one choice.
  app.get('/item-groups', async (req) => {
    requireCap(req, 'items.view');
    const q = z.object({ manufacturer_id: z.coerce.number().int().optional() }).parse(req.query);
    return rows(pool, `
      SELECT i.manufacturer_id, i.item_group AS name, count(*)::int AS item_count
        FROM item i
       WHERE i.active AND i.item_group <> '' AND ($1::int IS NULL OR i.manufacturer_id = $1)
       GROUP BY i.manufacturer_id, i.item_group
       ORDER BY i.item_group`, [q.manufacturer_id ?? null]);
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

  // An item's company is fixed (R11c); its group can be changed by an Admin or Super Admin at any time (R11d).
  app.put('/items/:id', async (req) => {
    requireCap(req, 'items.manage');
    const id = Number((req.params as any).id);
    const b = itemBody.extend({ manufacturer_id: z.number().int().optional() }).parse(req.body);
    const old = await one(pool, 'SELECT manufacturer_id, item_group FROM item WHERE id = $1', [id]);
    if (!old) throw notFound('Item');
    if (b.manufacturer_id !== undefined && b.manufacturer_id !== old.manufacturer_id) throw new HttpError(400, "An item's company can't be changed");
    const group = (req.body as any)?.item_group === undefined ? old.item_group : b.item_group;
    await pool.query(
      `UPDATE item SET name = $2, unit = $3, content = $4, item_group = $5, min_stock = $6, active = $7 WHERE id = $1`,
      [id, b.name, b.unit, b.content, group, b.min_stock, b.active]);
    await audit(pool, req.user.id, 'UPDATE', 'item', id, { ...b, item_group: group });
    return { id };
  });

  // Grouping (R11d): an Admin or Super Admin sets — or changes, or clears — the group of one or more items at once.
  app.put('/items/group', async (req) => {
    requireCap(req, 'items.group');
    const b = z.object({ item_ids: z.array(z.number().int()).min(1, 'Choose at least one item').max(3000),
                         item_group: z.string().trim().max(80) }).parse(req.body);
    return tx(async (c) => {
      const before = await rows(c, 'SELECT id, item_group FROM item WHERE id = ANY($1) ORDER BY id FOR UPDATE', [b.item_ids]);
      if (before.length !== new Set(b.item_ids).size) throw notFound('Item');
      await c.query('UPDATE item SET item_group = $2 WHERE id = ANY($1)', [b.item_ids, b.item_group]);
      await audit(c, req.user.id, 'SET_GROUP', 'item', null, { item_group: b.item_group, items: before });
      return { updated: before.length };
    });
  });

  // Rate Update: every SKU (item + MRP) with its rates and current stock. Unrated first (R20).
  app.get('/rates', async (req) => {
    requireCap(req, 'rates.view');
    const q = z.object({
      pending: queryFlag.optional(),
      manufacturer_id: z.coerce.number().int().optional(),
      item_group: z.string().trim().optional(),
      q: z.string().trim().optional(),
    }).parse(req.query);
    return rows(pool, `
      SELECT s.id, s.mrp, s.r1, s.r2, s.r3, s.rates_set_at, u.full_name AS rates_set_by,
             i.id AS item_id, i.name AS item, i.unit, i.content, i.item_group, m.name AS manufacturer,
             st.physical_qty, st.reserved_qty, st.physical_qty - st.reserved_qty AS available_qty
        FROM sku s JOIN item i ON i.id = s.item_id JOIN manufacturer m ON m.id = i.manufacturer_id
        JOIN sku_stock st ON st.sku_id = s.id
        LEFT JOIN app_user u ON u.id = s.rates_set_by
       WHERE ($1::boolean IS NOT TRUE OR s.r1 IS NULL)
         AND ($2::int IS NULL OR i.manufacturer_id = $2)
         AND ($3::text IS NULL OR i.name ILIKE '%' || $3 || '%' OR i.item_group ILIKE '%' || $3 || '%')
         AND ($4::text IS NULL OR i.item_group = $4)
       ORDER BY (s.r1 IS NULL) DESC, m.name, i.name, s.mrp
       LIMIT 3000`,
      [q.pending ?? null, q.manufacturer_id ?? null, q.q || null, q.item_group || null]);
  });

  // Setting R1/R2/R3 makes the SKU orderable; affects only orders submitted afterwards (R21).
  // Super Admin only (R11a); Admins only see them.
  app.put('/skus/:id/rates', async (req) => {
    requireCap(req, 'rates.manage');
    const id = Number((req.params as any).id);
    const b = parseRates(req.body);
    await tx((c) => setRates(c, id, b, req.user.id));
    return { ok: true };
  });

}
