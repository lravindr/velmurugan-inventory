import type pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, notFound, one, pool, rows, tx } from '../db.js';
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
      in_stock: z.coerce.boolean().optional(),
    }).parse(req.query);
    return rows(pool, `
      SELECT s.id AS sku_id, s.mrp, s.r1 IS NOT NULL AS rated, i.id AS item_id, i.name AS item, i.unit,
             i.content, i.item_group, i.min_stock, m.name AS manufacturer,
             st.physical_qty, st.reserved_qty, st.physical_qty - st.reserved_qty AS available_qty,
             st.expired_qty, st.inspection_qty,
             (i.min_stock IS NOT NULL AND st.physical_qty - st.reserved_qty < i.min_stock) AS low_stock
        FROM sku s JOIN sku_stock st ON st.sku_id = s.id
        JOIN item i ON i.id = s.item_id JOIN manufacturer m ON m.id = i.manufacturer_id
       WHERE ($1::int IS NULL OR i.manufacturer_id = $1)
         AND ($2::text IS NULL OR i.name ILIKE '%' || $2 || '%' OR i.item_group ILIKE '%' || $2 || '%')
         AND ($3::boolean IS NOT TRUE OR st.physical_qty + st.expired_qty + st.inspection_qty > 0)
         AND ($4::text IS NULL OR i.item_group = $4)
       ORDER BY m.name, i.name, s.mrp
       LIMIT 5000`, [q.manufacturer_id ?? null, q.q || null, q.in_stock ?? null, q.item_group || null]);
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
      SELECT ${BATCH_COLUMNS}, CASE WHEN $2 THEN b.cost_per_box END AS cost_per_box
        ${BATCH_JOINS}
       WHERE b.sku_id = $1 ORDER BY b.expiry_month, b.id`, [id, can(req, 'cost.view')]);
    return { ...sku, batches };
  });

  app.get('/batches/lookup', async (req) => {
    requireCap(req, 'stock.view');
    const { barcode } = z.object({ barcode: z.string().trim().min(1) }).parse(req.query);
    const b = await one(pool, `SELECT ${BATCH_COLUMNS} ${BATCH_JOINS} WHERE b.barcode = $1`, [barcode]);
    if (!b) throw notFound(`Barcode ${barcode}`);
    return b;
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

  app.put('/batches/:id/cost', async (req) => {
    requireCap(req, 'cost.view');
    const id = Number((req.params as any).id);
    const { cost_per_box } = z.object({ cost_per_box: z.number().min(0).multipleOf(0.01) }).parse(req.body);
    const b = await one(pool, 'UPDATE batch SET cost_per_box = $2 WHERE id = $1 RETURNING id', [id, cost_per_box]);
    if (!b) throw notFound('Batch');
    await audit(pool, req.user.id, 'SET_COST', 'batch', id, { cost_per_box });
    return b;
  });

  // Stock adjustments with a reason; Super Admin only (R9, R11).
  app.post('/adjustments', async (req) => {
    requireCap(req, 'stock.adjust');
    const b = z.object({
      batch_id: z.number().int(),
      qty_change: z.number().int().refine((n) => n !== 0, 'cannot be zero'),
      reason: z.enum(['DAMAGED', 'EXPIRED', 'COUNT_CORRECTION', 'OTHER']),
      note: z.string().trim().default(''),
    }).parse(req.body);
    if (b.reason === 'OTHER' && !b.note) throw new HttpError(400, 'Add a note explaining the adjustment');
    if ((b.reason === 'DAMAGED' || b.reason === 'EXPIRED') && b.qty_change > 0) {
      throw new HttpError(400, 'Damaged or expired adjustments must reduce stock');
    }
    return tx(async (c) => {
      const adj = await one(c,
        'INSERT INTO adjustment (batch_id, qty_change, reason, note, user_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [b.batch_id, b.qty_change, b.reason, b.note, req.user.id]);
      await moveStock(c, { batchId: b.batch_id, bucket: 'SELLABLE', qty: b.qty_change, reason: 'ADJUSTMENT',
        refType: 'adjustment', refId: adj.id, note: `${b.reason}${b.note ? ': ' + b.note : ''}`, userId: req.user.id });
      await audit(c, req.user.id, 'ADJUST', 'batch', b.batch_id, b);
      // Less stock than is reserved: cut the newest orders (R14).
      const reduced = b.qty_change < 0
        ? await reconcileReservations(c, [(await one(c, 'SELECT sku_id FROM batch WHERE id = $1', [b.batch_id])).sku_id], req.user.id)
        : [];
      return { ...adj, orders_reduced: reduced };
    });
  });

  app.get('/adjustments', async (req) => {
    requireCap(req, 'stock.view');
    return rows(pool, `
      SELECT a.id, a.created_at, a.qty_change, a.reason, a.note, u.full_name AS user_name,
             b.barcode, to_char(b.expiry_month, 'MM/YYYY') AS expiry, s.mrp, i.name AS item, m.name AS manufacturer
        FROM adjustment a JOIN app_user u ON u.id = a.user_id JOIN batch b ON b.id = a.batch_id
        JOIN sku s ON s.id = b.sku_id JOIN item i ON i.id = s.item_id JOIN manufacturer m ON m.id = i.manufacturer_id
       ORDER BY a.id DESC LIMIT 500`);
  });

  // Expired batches still holding stock (R31): unsellable until written off.
  app.get('/expired', async (req) => {
    requireCap(req, 'stock.view');
    return rows(pool, `SELECT ${BATCH_COLUMNS} ${BATCH_JOINS}
                        WHERE batch_is_expired(b.expiry_month) AND b.sellable_qty > 0
                        ORDER BY b.expiry_month, m.name, i.name`);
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
      await audit(c, req.user.id, 'WRITE_OFF_EXPIRED', 'batch', batchId, { qty: b.sellable_qty });
      return { written_off: b.sellable_qty };
    });
  });

  // Pending inspection queue (R16, R37): Super Admin restores to sellable or writes off.
  app.get('/inspection', async (req) => {
    requireCap(req, 'stock.view');
    const { status } = z.object({ status: z.enum(['PENDING', 'RESTORED', 'WRITTEN_OFF']).default('PENDING') }).parse(req.query);
    return rows(pool, `
      SELECT x.id, x.qty, x.source, x.source_ref, x.status, x.created_at, x.resolved_at, ru.full_name AS resolved_by,
             x.batch_id, b.barcode, to_char(b.expiry_month, 'MM/YYYY') AS expiry, x.sku_id, s.mrp,
             i.name AS item, m.name AS manufacturer
        FROM inspection_item x JOIN sku s ON s.id = x.sku_id JOIN item i ON i.id = s.item_id
        JOIN manufacturer m ON m.id = i.manufacturer_id LEFT JOIN batch b ON b.id = x.batch_id
        LEFT JOIN app_user ru ON ru.id = x.resolved_by
       WHERE x.status = $1 ORDER BY x.id DESC LIMIT 500`, [status]);
  });

  app.post('/inspection/:id/restore', async (req) => {
    requireCap(req, 'inspection.manage');
    const id = Number((req.params as any).id);
    const { batch_id } = z.object({ batch_id: z.number().int().optional() }).parse(req.body ?? {});
    return tx(async (c) => {
      const x = await one(c, "SELECT * FROM inspection_item WHERE id = $1 AND status = 'PENDING' FOR UPDATE", [id]);
      if (!x) throw notFound('Pending inspection item');
      const targetId = x.batch_id ?? batch_id;
      if (!targetId) throw new HttpError(400, 'Choose the batch to put this stock into');
      const target = await one(c, 'SELECT sku_id, batch_is_expired(expiry_month) AS expired FROM batch WHERE id = $1', [targetId]);
      if (!target || target.sku_id !== x.sku_id) throw new HttpError(400, 'The batch must be the same item and MRP');
      if (target.expired) throw new HttpError(400, 'Cannot restore into an expired batch');
      if (x.batch_id) {
        await moveStock(c, { batchId: x.batch_id, bucket: 'INSPECTION', qty: -x.qty, reason: 'RESTORE',
          refType: 'inspection', refId: id, userId: req.user.id });
      }
      await moveStock(c, { batchId: targetId, bucket: 'SELLABLE', qty: x.qty, reason: 'RESTORE',
        refType: 'inspection', refId: id, userId: req.user.id });
      await c.query("UPDATE inspection_item SET status = 'RESTORED', batch_id = $2, resolved_by = $3, resolved_at = now() WHERE id = $1",
        [id, targetId, req.user.id]);
      await audit(c, req.user.id, 'RESTORE', 'inspection_item', id, { batch_id: targetId });
      return { ok: true };
    });
  });

  app.post('/inspection/:id/write-off', async (req) => {
    requireCap(req, 'inspection.manage');
    const id = Number((req.params as any).id);
    return tx(async (c) => {
      const x = await one(c, "SELECT * FROM inspection_item WHERE id = $1 AND status = 'PENDING' FOR UPDATE", [id]);
      if (!x) throw notFound('Pending inspection item');
      // Unknown-barcode items never entered a batch, so only known batches have stock to remove.
      if (x.batch_id) {
        await moveStock(c, { batchId: x.batch_id, bucket: 'INSPECTION', qty: -x.qty, reason: 'WRITE_OFF',
          refType: 'inspection', refId: id, userId: req.user.id });
      }
      await c.query("UPDATE inspection_item SET status = 'WRITTEN_OFF', resolved_by = $2, resolved_at = now() WHERE id = $1",
        [id, req.user.id]);
      await audit(c, req.user.id, 'WRITE_OFF', 'inspection_item', id);
      return { ok: true };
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
