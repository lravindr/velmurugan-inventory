import type pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, notFound, one, pool, rows, tx, queryFlag } from '../db.js';
import { can, requireCap } from '../auth.js';
import { overReservedSkus, reconcileReservations } from '../orders.js';

/** Writes a ledger row and moves the batch's cached balance by the same amount. */
export async function moveStock(c: pg.PoolClient, m: {
  batchId: number; bucket: 'SELLABLE' | 'INSPECTION'; qty: number; reason: string;
  refType?: string; refId?: number; note?: string; userId: number;
}) {
  const col = m.bucket === 'SELLABLE' ? 'sellable_qty' : 'inspection_qty';
  const res = await c.query(`UPDATE batch SET ${col} = ${col} + $2 WHERE id = $1 AND ${col} + $2 >= 0 RETURNING ${col}`,
    [m.batchId, m.qty]);
  if (res.rowCount === 0) throw new HttpError(400, 'Not enough stock in this batch');
  await c.query(
    `INSERT INTO stock_ledger (batch_id, bucket, qty_change, reason, ref_type, ref_id, note, user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [m.batchId, m.bucket, m.qty, m.reason, m.refType ?? null, m.refId ?? null, m.note ?? null, m.userId]);
}

const BATCH_COLUMNS = `
  b.id, b.barcode, b.sku_id, to_char(b.expiry_month, 'MM/YYYY') AS expiry, b.expiry_month,
  batch_is_expired(b.expiry_month) AS expired, b.received_qty, b.sellable_qty, b.inspection_qty,
  r.receipt_no, r.receipt_date, r.vehicle_no, r.is_opening,
  s.mrp, i.name AS item, i.unit, i.content, m.name AS manufacturer`;

const BATCH_JOINS = `
  FROM batch b JOIN receipt r ON r.id = b.receipt_id JOIN sku s ON s.id = b.sku_id
  JOIN item i ON i.id = s.item_id JOIN manufacturer m ON m.id = i.manufacturer_id`;

export async function stockRoutes(app: FastifyInstance) {
  // Physical / reserved / available per SKU (item + MRP).
  app.get('/stock', async (req) => {
    requireCap(req, 'stock.view');
    const q = z.object({
      manufacturer_id: z.coerce.number().int().optional(),
      item_group: z.string().trim().optional(),
      q: z.string().trim().optional(),
      in_stock: queryFlag.optional(),
      ungrouped: queryFlag.optional(),
    }).parse(req.query);
    return rows(pool, `
      SELECT s.id AS sku_id, s.mrp, s.r1 IS NOT NULL AS rated,
             CASE WHEN $7 THEN s.r1 END AS r1, CASE WHEN $7 THEN s.r2 END AS r2, CASE WHEN $7 THEN s.r3 END AS r3, i.id AS item_id, i.name AS item, i.unit,
             i.content, i.item_group, i.min_stock, i.active, i.manufacturer_id, m.name AS manufacturer, m.active AS manufacturer_active,
             st.physical_qty, st.reserved_qty, st.physical_qty - st.reserved_qty AS available_qty,
             st.expired_qty, st.inspection_qty, st.pending_qty,
             (i.min_stock IS NOT NULL AND st.physical_qty - st.reserved_qty < i.min_stock) AS low_stock
        FROM sku s JOIN sku_stock st ON st.sku_id = s.id
        JOIN item i ON i.id = s.item_id JOIN manufacturer m ON m.id = i.manufacturer_id
       WHERE ($1::int IS NULL OR i.manufacturer_id = $1)
         AND ($2::text IS NULL OR i.name ILIKE '%' || $2 || '%' OR i.item_group ILIKE '%' || $2 || '%')
         AND ($3::boolean IS NOT TRUE OR st.physical_qty + st.expired_qty + st.inspection_qty + st.pending_qty > 0)
         AND ($4::text IS NULL OR i.item_group = $4)
         AND ($6::boolean IS NOT TRUE OR i.item_group IS NULL OR i.item_group = '')
         -- A Sales Rep sees only what can be ordered now: free boxes of rated, active items.
         AND (NOT $5 OR (st.physical_qty - st.reserved_qty > 0 AND s.r1 IS NOT NULL AND i.active AND m.active))
       ORDER BY m.name, i.name, s.mrp
       LIMIT 5000`, [q.manufacturer_id ?? null, q.q || null, q.in_stock ?? null, q.item_group || null, req.user.role === 'SALES_REP', q.ungrouped ?? null,
           // R1/R2/R3: the Admin and Super Admin, and the Sales Rep, who quotes them to stores (MRP is the shop's selling price).
           can(req, 'rates.view') || req.user.role === 'SALES_REP']);
  });

  app.get('/stock/skus/:id', async (req) => {
    requireCap(req, 'stock.view');
    const id = Number((req.params as any).id);
    const sku = await one(pool, `
      SELECT s.id AS sku_id, s.mrp, s.r1 IS NOT NULL AS rated, i.name AS item, i.unit, i.content, m.name AS manufacturer,
             st.physical_qty, st.reserved_qty, st.physical_qty - st.reserved_qty AS available_qty, st.expired_qty, st.inspection_qty
        FROM sku s JOIN sku_stock st ON st.sku_id = s.id JOIN item i ON i.id = s.item_id
        JOIN manufacturer m ON m.id = i.manufacturer_id WHERE s.id = $1`, [id]);
    if (!sku) throw notFound('SKU');
    const batches = await rows(pool, `
      SELECT ${BATCH_COLUMNS}
        ${BATCH_JOINS}
       WHERE b.sku_id = $1 ORDER BY b.expiry_month, b.id`, [id]);
    return { ...sku, batches };
  });

  app.get('/batches/lookup', async (req) => {
    requireCap(req, 'stock.view', 'returns.receive');   // also when scanning returned boxes
    const { barcode } = z.object({ barcode: z.string().trim().min(1) }).parse(req.query);
    // A box label (1000123-07) finds its batch, plus the box itself; a batch number finds the batch.
    const box = await one(pool, 'SELECT batch_id, code, seq, status FROM box WHERE code = $1', [barcode]);
    const b = await one(pool, `SELECT ${BATCH_COLUMNS} ${BATCH_JOINS} WHERE ${box ? 'b.id = $1' : 'b.barcode = $1'}`, [box ? box.batch_id : barcode]);
    if (!b) throw notFound(`Barcode ${barcode}`);
    return { ...b, box: box ? { code: box.code, seq: box.seq, status: box.status } : null };
  });

  app.get('/batches/:id/ledger', async (req) => {
    requireCap(req, 'stock.view');
    const id = Number((req.params as any).id);
    const batch = await one(pool, `SELECT ${BATCH_COLUMNS} ${BATCH_JOINS} WHERE b.id = $1`, [id]);
    if (!batch) throw notFound('Batch');
    const entries = await rows(pool, `
      SELECT l.id, l.created_at, l.bucket, l.qty_change, l.reason, l.ref_type, l.ref_id, l.note, u.full_name AS user_name,
             sum(l.qty_change) FILTER (WHERE l.bucket = 'SELLABLE') OVER (ORDER BY l.id) AS sellable_after
        FROM stock_ledger l JOIN app_user u ON u.id = l.user_id
       WHERE l.batch_id = $1 ORDER BY l.id`, [id]);
    return { batch, entries };
  });

  // Near expiry (Super Admin only): batches holding stock that expire within `days` (default: the
  // near-expiry setting), soonest first. Batches already expired come first so they can be written off (R31).
  app.get('/near-expiry', async (req) => {
    requireCap(req, 'stock.adjust');
    const q = z.object({ days: z.coerce.number().int().min(0).max(3650).optional() }).parse(req.query);
    const days = q.days ?? Number((await one(pool, "SELECT value FROM setting WHERE key = 'near_expiry_days'"))?.value ?? 60);
    const list = await rows(pool, `
      SELECT ${BATCH_COLUMNS}, i.item_group,
             ((b.expiry_month + interval '1 month')::date - (now() AT TIME ZONE 'Asia/Kolkata')::date) AS days_left
        ${BATCH_JOINS}
       WHERE b.sellable_qty > 0
         AND (b.expiry_month + interval '1 month')::date - (now() AT TIME ZONE 'Asia/Kolkata')::date <= $1
       ORDER BY b.expiry_month, m.name, i.name`, [days]);
    return { days, batches: list };
  });

  app.post('/expired/:batchId/write-off', async (req) => {
    requireCap(req, 'stock.adjust');
    const batchId = Number((req.params as any).batchId);
    return tx(async (c) => {
      const b = await one(c, 'SELECT sellable_qty, batch_is_expired(expiry_month) AS expired FROM batch WHERE id = $1 FOR UPDATE', [batchId]);
      if (!b) throw notFound('Batch');
      if (!b.expired) throw new HttpError(400, 'This batch has not expired');
      if (b.sellable_qty === 0) throw new HttpError(400, 'Nothing left to write off');
      await moveStock(c, { batchId, bucket: 'SELLABLE', qty: -b.sellable_qty, reason: 'WRITE_OFF',
        note: 'Expired stock written off', userId: req.user.id });
      await c.query("UPDATE box SET status = 'WRITTEN_OFF' WHERE batch_id = $1 AND status = 'IN_STOCK'", [batchId]);
      await audit(c, req.user.id, 'WRITE_OFF_EXPIRED', 'batch', batchId, { qty: b.sellable_qty });
      return { written_off: b.sellable_qty };
    });
  });

  // Old labels (R29a): units still carrying a per-unit code from before Dec 2026 (e.g. 1000123-07) are written off by
  // the Super Admin, one scan per unit. Reservations above the stock left are cut, as for expired stock (R31).
  app.post('/old-labels/write-off', async (req) => {
    requireCap(req, 'stock.adjust');
    const { code } = z.object({ code: z.string().trim().min(1) }).parse(req.body);
    return tx(async (c) => {
      const box = await one(c, `SELECT x.id, x.code, x.status, x.batch_id, b.barcode, b.sku_id, i.name AS item, k.mrp
                                   FROM box x JOIN batch b ON b.id = x.batch_id JOIN sku k ON k.id = b.sku_id JOIN item i ON i.id = k.item_id
                                  WHERE x.code = $1 FOR UPDATE OF x, b`, [code]);
      if (!box) {
        const batch = await one(c, 'SELECT 1 FROM batch WHERE barcode = $1', [code]);
        throw new HttpError(400, batch ? `${code} is a current batch label, not an old one — nothing written off` : `Unknown label ${code}`);
      }
      if (box.status !== 'IN_STOCK') {
        throw new HttpError(409, `${box.code} is ${box.status === 'WRITTEN_OFF' ? 'already written off' : box.status === 'ON_TRUCK' ? 'on a truck' : 'already delivered'}`);
      }
      await moveStock(c, { batchId: box.batch_id, bucket: 'SELLABLE', qty: -1, reason: 'WRITE_OFF', note: `Old label ${box.code} written off`, userId: req.user.id });
      await c.query("UPDATE box SET status = 'WRITTEN_OFF' WHERE id = $1", [box.id]);
      await audit(c, req.user.id, 'WRITE_OFF_OLD_LABEL', 'batch', box.batch_id, { code: box.code });
      const reduced = await reconcileReservations(c, await overReservedSkus(c), req.user.id);
      return { code: box.code, item: box.item, mrp: box.mrp, batch: box.barcode, orders_reduced: reduced };
    });
  });

  // Runs nightly (see index.ts); also callable by a Super Admin. Batches that expired make
  // physical stock drop, so reservations above it are cut (R31).
  app.post('/jobs/reconcile', async (req) => {
    requireCap(req, 'stock.adjust');
    return tx(async (c) => ({ orders_reduced: await reconcileReservations(c, await overReservedSkus(c), req.user.id) }));
  });

  // Cached batch balances must equal the ledger sums.
  app.get('/integrity', async (req) => {
    requireCap(req, 'stock.adjust');
    return rows(pool, `
      SELECT b.id, b.barcode, b.sellable_qty, b.inspection_qty,
             coalesce(sum(l.qty_change) FILTER (WHERE l.bucket = 'SELLABLE'), 0)::int AS ledger_sellable,
             coalesce(sum(l.qty_change) FILTER (WHERE l.bucket = 'INSPECTION'), 0)::int AS ledger_inspection
        FROM batch b LEFT JOIN stock_ledger l ON l.batch_id = b.id
       GROUP BY b.id
      HAVING b.sellable_qty <> coalesce(sum(l.qty_change) FILTER (WHERE l.bucket = 'SELLABLE'), 0)
          OR b.inspection_qty <> coalesce(sum(l.qty_change) FILTER (WHERE l.bucket = 'INSPECTION'), 0)`);
  });
}
