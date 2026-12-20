import type pg from 'pg';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, financialYear, nextNumber, notFound, one, pool, rows, todayIst, tx } from '../db.js';
import { requireCap } from '../auth.js';
import { lockSkus, refreshOrderStatus } from '../orders.js';
import { moveStock } from './stock.js';

/** Open quantity of a line not yet planned on any open load. */
const PLANNABLE = `(l.qty_ordered - l.qty_invoiced - l.qty_cancelled
  - coalesce((SELECT sum(ll.planned_qty) FROM load_line ll WHERE ll.order_line_id = l.id AND ll.load_open), 0))`;

/** A Delivery Agent sees and works only on the trucks they created; the Super Admin sees all. */
const loadOwner = (req: FastifyRequest) => (req.user.role === 'DELIVERY_AGENT' ? req.user.id : null);
async function ownLoad(req: FastifyRequest, loadId: number) {
  const owner = loadOwner(req);
  if (owner === null) return;
  const load = await one(pool, 'SELECT created_by FROM load WHERE id = $1', [loadId]);
  if (!load || load.created_by !== owner) throw notFound('Load');
}

async function lockOpenLoad(c: pg.PoolClient, loadId: number) {
  const load = await one(c, 'SELECT * FROM load WHERE id = $1 FOR UPDATE', [loadId]);
  if (!load) throw notFound('Load');
  if (load.status !== 'OPEN') throw new HttpError(400, `This load is ${load.status.toLowerCase()}`);
  return load;
}

/** Every line on a load with its planned and scanned quantities, in store order (load sheet order). */
async function loadLines(db: pg.PoolClient | pg.Pool, loadId: number) {
  return rows(db, `
    SELECT ll.id, ll.planned_qty, coalesce(sc.scanned, 0)::int AS scanned_qty,
           l.id AS order_line_id, l.sku_id, l.rate_locked AS rate, o.id AS order_id, o.order_no,
           s.id AS store_id, s.name AS store, a.name AS area,
           k.mrp, i.name AS item, i.unit, i.content, m.name AS manufacturer
      FROM load_line ll JOIN order_line l ON l.id = ll.order_line_id JOIN sales_order o ON o.id = l.order_id
      JOIN store s ON s.id = o.store_id AND s.active JOIN area a ON a.id = s.area_id
      JOIN sku k ON k.id = l.sku_id JOIN item i ON i.id = k.item_id JOIN manufacturer m ON m.id = i.manufacturer_id
      LEFT JOIN LATERAL (SELECT sum(qty) AS scanned FROM load_scan WHERE load_line_id = ll.id) sc ON true
     WHERE ll.load_id = $1
     ORDER BY a.name, s.name, o.id, m.name, i.name, k.mrp`, [loadId]);
}

/**
 * Delivery Note suggestion (R36a): which batches to load for `need` boxes of a SKU — oldest expiry first (then the
 * oldest receipt), skipping expired batches and boxes already scanned onto any open truck.
 */
async function oldestFirst(db: pg.PoolClient | pg.Pool, skuId: number, need: number) {
  if (need <= 0) return [];
  const batches = await rows(db, `
    SELECT b.id, b.barcode, to_char(b.expiry_month, 'MM/YYYY') AS expiry,
           b.sellable_qty - coalesce((SELECT sum(sc.qty) FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id
                                       WHERE sc.batch_id = b.id AND ll.load_open), 0)::int
             - (SELECT count(*) FROM box x WHERE x.batch_id = b.id AND NOT x.approved AND x.status = 'IN_STOCK')::int AS free
      FROM batch b
     WHERE b.sku_id = $1 AND NOT batch_is_expired(b.expiry_month) AND b.sellable_qty > 0
     ORDER BY b.expiry_month, b.id`, [skuId]);
  const out: { batch_id: number; barcode: string; expiry: string; qty: number }[] = [];
  for (const b of batches) {
    if (need <= 0) break;
    if (b.free <= 0) continue;
    const qty = Math.min(b.free, need);
    out.push({ batch_id: b.id, barcode: b.barcode, expiry: b.expiry, qty });
    need -= qty;
  }
  return out;
}

/**
 * Labels printed before Dec 2026 carried a per-unit code (1000123-07). They are no longer used for loading or returns:
 * the Super Admin writes those units off by scanning them (Dashboard › Write off old stock).
 */
export async function refuseOldLabel(c: pg.PoolClient, code: string) {
  if (await one(c, 'SELECT 1 FROM box WHERE code = $1', [code])) {
    throw new HttpError(409, `${code} is an old label: give the unit to the Super Admin to write off (Dashboard › Write off old stock)`);
  }
}

export async function dispatchRoutes(app: FastifyInstance) {
  // Which districts have reserved orders waiting, to decide where trucks go today (R4a).
  app.get('/dispatch/overview', async (req) => {
    requireCap(req, 'dispatch.plan');
    return rows(pool, `
      SELECT d.id AS district_id, d.name AS district,
             count(DISTINCT o.store_id)::int AS stores, count(DISTINCT o.id)::int AS orders,
             sum(${PLANNABLE})::int AS boxes, sum(${PLANNABLE} * l.rate_locked)::numeric(12,2) AS value,
             min(o.submitted_at) AS oldest,
             (SELECT count(*) FROM load ld WHERE ld.district_id = d.id AND ld.status = 'OPEN')::int AS open_loads
        FROM sales_order o JOIN order_line l ON l.order_id = o.id JOIN store s ON s.id = o.store_id AND s.active
        JOIN district d ON d.id = s.district_id
       WHERE o.status = 'SUBMITTED' AND ${PLANNABLE} > 0
       GROUP BY d.id ORDER BY min(o.submitted_at)`);
  });

  app.get('/loads', async (req) => {
    requireCap(req, 'dispatch.scan');
    const q = z.object({ status: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['OPEN', 'CLOSED', 'CANCELLED']).optional()), date: z.string().optional() }).parse(req.query);
    return rows(pool, `
      SELECT ld.id, ld.load_no, ld.load_date, ld.vehicle_no, ld.driver_name, ld.status, ld.created_at, ld.closed_at,
             d.name AS district, u.full_name AS created_by,
             (SELECT count(DISTINCT o.store_id) FROM load_line ll JOIN order_line l ON l.id = ll.order_line_id
               JOIN sales_order o ON o.id = l.order_id WHERE ll.load_id = ld.id)::int AS stores,
             (SELECT coalesce(sum(planned_qty), 0) FROM load_line WHERE load_id = ld.id)::int AS planned,
             (SELECT coalesce(sum(sc.qty), 0) FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id WHERE ll.load_id = ld.id)::int AS scanned,
             (SELECT count(*) FROM invoice WHERE load_id = ld.id)::int AS invoices
        FROM load ld JOIN district d ON d.id = ld.district_id JOIN app_user u ON u.id = ld.created_by
       WHERE ($1::text IS NULL OR ld.status = $1) AND ($2::date IS NULL OR ld.load_date = $2)
         AND ($3::int IS NULL OR ld.created_by = $3)
       ORDER BY ld.id DESC LIMIT 300`, [q.status ?? null, q.date || null, loadOwner(req)]);
  });

  app.post('/loads', async (req) => {
    requireCap(req, 'dispatch.plan');
    const b = z.object({
      district_id: z.number().int(),
      vehicle_no: z.string().trim().min(1, 'vehicle number is required').transform((s) => s.toUpperCase()),
      driver_name: z.string().trim().min(1, 'driver name is required'),
    }).parse(req.body);
    return tx(async (c) => {
      const d = await one(c, 'SELECT id FROM district WHERE id = $1', [b.district_id]);
      if (!d) throw new HttpError(400, 'District not found');
      const today = await todayIst(c);
      const loadNo = await nextNumber(c, 'LOAD', today);
      const load = await one(c,
        `INSERT INTO load (load_no, load_date, district_id, vehicle_no, driver_name, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, load_no`,
        [loadNo, today, b.district_id, b.vehicle_no, b.driver_name, req.user.id]);
      await audit(c, req.user.id, 'CREATE', 'load', load.id, b);
      return load;
    });
  });

  app.get('/loads/:id', async (req) => {
    requireCap(req, 'dispatch.scan');
    const id = Number((req.params as any).id);
    await ownLoad(req, id);
    const load = await one(pool, `
      SELECT ld.*, d.name AS district, u.full_name AS created_by_name
        FROM load ld JOIN district d ON d.id = ld.district_id JOIN app_user u ON u.id = ld.created_by WHERE ld.id = $1`, [id]);
    if (!load) throw notFound('Load');
    const lines = await loadLines(pool, id);
    const scans = await rows(pool, `
      SELECT sc.id, sc.qty, sc.scanned_at, coalesce(bx.code, b.barcode) AS barcode, i.name AS item, k.mrp, s.name AS store, u.full_name AS scanned_by,
             fb.barcode AS swapped_from
        FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id JOIN batch b ON b.id = sc.batch_id
        LEFT JOIN box bx ON bx.id = sc.box_id
        LEFT JOIN batch fb ON fb.id = sc.swapped_from_batch_id
        JOIN order_line l ON l.id = ll.order_line_id JOIN sku k ON k.id = l.sku_id JOIN item i ON i.id = k.item_id
        JOIN sales_order o ON o.id = l.order_id JOIN store s ON s.id = o.store_id AND s.active JOIN app_user u ON u.id = sc.scanned_by
       WHERE ll.load_id = $1 ORDER BY sc.id DESC LIMIT 200`, [id]);
    const invoices = await rows(pool, 'SELECT id, invoice_no, store_name, total FROM invoice WHERE load_id = $1 ORDER BY id', [id]);
    return { ...load, lines, scans, invoices };
  });

  /**
   * Delivery Note (R36a): per item + MRP on the load, the barcodes to load (oldest first) for what is still to be
   * scanned, and the barcodes already loaded — with any swap for a different box of the same item + MRP.
   */
  app.get('/loads/:id/delivery-note', async (req) => {
    requireCap(req, 'dispatch.scan');
    const id = Number((req.params as any).id);
    await ownLoad(req, id);
    const load = await one(pool, `SELECT ld.*, d.name AS district FROM load ld JOIN district d ON d.id = ld.district_id WHERE ld.id = $1`, [id]);
    if (!load) throw notFound('Load');
    const lines = await loadLines(pool, id);
    const bySku = new Map<number, any>();
    for (const l of lines) {
      const x = bySku.get(l.sku_id) ?? { sku_id: l.sku_id, manufacturer: l.manufacturer, item: l.item, unit: l.unit, content: l.content,
                                         mrp: l.mrp, planned: 0, scanned: 0 };
      x.planned += l.planned_qty; x.scanned += l.scanned_qty;
      bySku.set(l.sku_id, x);
    }
    const loaded = await rows(pool, `
      SELECT l.sku_id, b.barcode, to_char(b.expiry_month, 'MM/YYYY') AS expiry, sum(sc.qty)::int AS qty, fb.barcode AS swapped_from
        FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id JOIN order_line l ON l.id = ll.order_line_id
        JOIN batch b ON b.id = sc.batch_id LEFT JOIN batch fb ON fb.id = sc.swapped_from_batch_id
       WHERE ll.load_id = $1 GROUP BY l.sku_id, b.barcode, b.expiry_month, fb.barcode ORDER BY b.expiry_month, b.barcode`, [id]);
    const items = [];
    for (const x of [...bySku.values()].sort((a, b) => `${a.manufacturer} ${a.item}`.localeCompare(`${b.manufacturer} ${b.item}`) || a.mrp - b.mrp)) {
      items.push({ ...x, loaded: loaded.filter((s) => s.sku_id === x.sku_id),
                   to_load: load.status === 'OPEN' ? await oldestFirst(pool, x.sku_id, x.planned - x.scanned) : [] });
    }
    return { load, items, lines };
  });

  // Orders in the load's district that still have quantity not on any open load.
  app.get('/loads/:id/candidates', async (req) => {
    requireCap(req, 'dispatch.plan');
    const id = Number((req.params as any).id);
    await ownLoad(req, id);
    const load = await one(pool, 'SELECT district_id FROM load WHERE id = $1', [id]);
    if (!load) throw notFound('Load');
    return rows(pool, `
      SELECT o.id AS order_id, o.order_no, o.submitted_at, s.id AS store_id, s.name AS store, a.name AS area,
             u.full_name AS rep, sum(${PLANNABLE})::int AS boxes, sum(${PLANNABLE} * l.rate_locked)::numeric(12,2) AS value
        FROM sales_order o JOIN order_line l ON l.order_id = o.id JOIN store s ON s.id = o.store_id AND s.active
        JOIN area a ON a.id = s.area_id JOIN app_user u ON u.id = o.rep_id
       WHERE o.status = 'SUBMITTED' AND s.district_id = $1 AND ${PLANNABLE} > 0
       GROUP BY o.id, s.id, a.name, u.full_name
       ORDER BY a.name, s.name, o.submitted_at`, [load.district_id]);
  });

  // Adds orders to a load: each line's whole plannable quantity is planned.
  app.post('/loads/:id/orders', async (req) => {
    requireCap(req, 'dispatch.plan');
    const id = Number((req.params as any).id);
    await ownLoad(req, id);
    const { order_ids } = z.object({ order_ids: z.array(z.number().int()).min(1) }).parse(req.body);
    return tx(async (c) => {
      const load = await lockOpenLoad(c, id);
      // Lock the lines first, then read what is left to plan (so two trucks can't both take it).
      await c.query('SELECT id FROM order_line WHERE order_id = ANY($1) ORDER BY id FOR UPDATE', [order_ids]);
      const lines = await rows(c, `
        SELECT l.id, ${PLANNABLE}::int AS plannable, o.id AS order_id, o.status, s.district_id
          FROM order_line l JOIN sales_order o ON o.id = l.order_id JOIN store s ON s.id = o.store_id AND s.active
         WHERE o.id = ANY($1) ORDER BY l.id`, [order_ids]);
      for (const l of lines) {
        if (l.status !== 'SUBMITTED') throw new HttpError(400, 'Only submitted orders can be loaded');
        if (l.district_id !== load.district_id) throw new HttpError(400, "An order's store is in a different district from this truck");
      }
      let added = 0;
      for (const l of lines.filter((x) => x.plannable > 0)) {
        await c.query('INSERT INTO load_line (load_id, order_line_id, planned_qty) VALUES ($1, $2, $3)', [id, l.id, l.plannable]);
        added++;
      }
      if (added === 0) throw new HttpError(400, 'Nothing left to load on these orders');
      await audit(c, req.user.id, 'PLAN', 'load', id, { order_ids, lines: added });
      return { lines_added: added };
    });
  });

  // Split / reduce a planned line (R4): the rest stays reserved for a later truck.
  app.put('/loads/:id/lines/:lineId', async (req) => {
    requireCap(req, 'dispatch.plan');
    const id = Number((req.params as any).id);
    await ownLoad(req, id);
    const lineId = Number((req.params as any).lineId);
    const { planned_qty } = z.object({ planned_qty: z.number().int().min(0) }).parse(req.body);
    return tx(async (c) => {
      await lockOpenLoad(c, id);
      await c.query(`SELECT l.id FROM order_line l JOIN load_line ll ON ll.order_line_id = l.id
                      WHERE ll.id = $1 AND ll.load_id = $2 FOR UPDATE OF l, ll`, [lineId, id]);
      const ll = await one(c, `
        SELECT ll.id, ll.planned_qty,
               l.qty_ordered - l.qty_invoiced - l.qty_cancelled
                 - coalesce((SELECT sum(o.planned_qty) FROM load_line o WHERE o.order_line_id = l.id AND o.load_open AND o.id <> ll.id), 0)::int AS max_qty,
               coalesce((SELECT sum(qty) FROM load_scan WHERE load_line_id = ll.id), 0)::int AS scanned
          FROM load_line ll JOIN order_line l ON l.id = ll.order_line_id WHERE ll.id = $1 AND ll.load_id = $2`, [lineId, id]);
      if (!ll) throw notFound('Load line');
      if (planned_qty < ll.scanned) throw new HttpError(400, `${ll.scanned} unit(s) are already scanned; remove scans first`);
      if (planned_qty > ll.max_qty) throw new HttpError(400, `Only ${ll.max_qty} unit(s) of this order line are not on another truck`);
      if (planned_qty === 0) await c.query('DELETE FROM load_line WHERE id = $1', [lineId]);
      else await c.query('UPDATE load_line SET planned_qty = $2 WHERE id = $1', [lineId, planned_qty]);
      await audit(c, req.user.id, 'REPLAN', 'load', id, { line: lineId, from: ll.planned_qty, to: planned_qty });
      return { ok: true };
    });
  });

  // Takes a whole order off the load (only if none of it is scanned yet).
  app.delete('/loads/:id/orders/:orderId', async (req) => {
    requireCap(req, 'dispatch.plan');
    const id = Number((req.params as any).id);
    await ownLoad(req, id);
    const orderId = Number((req.params as any).orderId);
    return tx(async (c) => {
      await lockOpenLoad(c, id);
      const scanned = await one(c, `
        SELECT count(*)::int AS n FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id
          JOIN order_line l ON l.id = ll.order_line_id WHERE ll.load_id = $1 AND l.order_id = $2`, [id, orderId]);
      if (scanned.n > 0) throw new HttpError(400, 'Some units of this order are already scanned; remove those scans first');
      const r = await c.query(`DELETE FROM load_line ll USING order_line l WHERE ll.order_line_id = l.id AND ll.load_id = $1 AND l.order_id = $2`, [id, orderId]);
      if (r.rowCount === 0) throw notFound('Order on this load');
      await audit(c, req.user.id, 'UNPLAN', 'load', id, { order_id: orderId });
      return { ok: true };
    });
  });

  /**
   * Scans a box label onto the truck. Refused for expired batches, items not on this load, more
   * boxes than planned, and boxes already promised to another open load (R7, R31, R36).
   * The boxes are given to this SKU's unfilled lines in load-sheet order.
   */
  app.post('/loads/:id/scan', async (req) => {
    requireCap(req, 'dispatch.scan');
    const id = Number((req.params as any).id);
    await ownLoad(req, id);
    // One scan is one unit (R29a): every label of a batch carries the batch barcode, e.g. 1000123, so each read counts
    // one more unit of that batch onto the truck.
    const b = z.object({ barcode: z.string().trim().min(1) }).parse(req.body);
    return tx(async (c) => {
      await lockOpenLoad(c, id);
      await refuseOldLabel(c, b.barcode);
      const batch = await one(c, `SELECT b.id AS batch_id, b.barcode, b.sku_id, batch_is_expired(b.expiry_month) AS expired, i.name AS item, k.mrp
                                    FROM batch b JOIN sku k ON k.id = b.sku_id JOIN item i ON i.id = k.item_id
                                   WHERE b.barcode = $1 FOR UPDATE OF b`, [b.barcode]);
      if (!batch) throw new HttpError(404, `Unknown barcode ${b.barcode}`);
      if (batch.expired) throw new HttpError(400, `${batch.barcode} has expired — do not load it`);
      const lines = (await loadLines(c, id)).filter((l) => l.sku_id === batch.sku_id);
      if (lines.length === 0) throw new HttpError(400, `${batch.item} (MRP ${batch.mrp}) is not on this load`);
      const remaining = lines.reduce((s, l) => s + l.planned_qty - l.scanned_qty, 0);
      if (remaining === 0) throw new HttpError(400, `All ${batch.item} (MRP ${batch.mrp}) for this load is already scanned`);

      // The unit this scan takes off the shelf: any of the batch's units still in the warehouse and approved.
      const unit = await one(c, `SELECT x.id, x.code FROM box x WHERE x.batch_id = $1 AND x.status = 'IN_STOCK' AND x.approved
                                 ORDER BY x.seq LIMIT 1 FOR UPDATE`, [batch.batch_id]);
      if (!unit) {
        const waiting = await one(c, "SELECT 1 FROM box WHERE batch_id = $1 AND status = 'IN_STOCK' AND NOT approved LIMIT 1", [batch.batch_id]);
        throw new HttpError(409, waiting ? `${batch.barcode} is waiting for the Super Admin's approval — it can't go out yet`
          : `No units of ${batch.barcode} are left in the warehouse — all are on trucks, delivered or written off`);
      }
      // A batch other than the Delivery Note's oldest-first suggestion is allowed — it's the same item + MRP, checked
      // above — and recorded as a swap for the batch it replaced (R36a).
      const suggested = await oldestFirst(c, batch.sku_id, remaining);
      const swappedFrom = suggested.length > 0 && !suggested.some((x) => x.batch_id === batch.batch_id) ? suggested[0] : null;

      const l = lines.find((x) => x.planned_qty > x.scanned_qty)!;
      await c.query(`INSERT INTO load_scan (load_line_id, batch_id, qty, scanned_by, swapped_from_batch_id, box_id)
                     VALUES ($1, $2, 1, $3, $4, $5)`, [l.id, batch.batch_id, req.user.id, swappedFrom?.batch_id ?? null, unit.id]);
      await c.query("UPDATE box SET status = 'ON_TRUCK' WHERE id = $1", [unit.id]);
      const planned = lines.reduce((s, x) => s + x.planned_qty, 0);
      return { item: batch.item, mrp: batch.mrp, box: batch.barcode, given: [{ store: l.store, qty: 1 }], scanned: planned - remaining + 1, planned,
               swapped_for: swappedFrom ? swappedFrom.barcode : null };
    });
  });

  app.delete('/loads/:id/scans/:scanId', async (req) => {
    requireCap(req, 'dispatch.scan');
    const id = Number((req.params as any).id);
    await ownLoad(req, id);
    const scanId = Number((req.params as any).scanId);
    return tx(async (c) => {
      await lockOpenLoad(c, id);
      const r = await c.query('DELETE FROM load_scan sc USING load_line ll WHERE sc.load_line_id = ll.id AND sc.id = $1 AND ll.load_id = $2 RETURNING sc.box_id', [scanId, id]);
      if (r.rowCount === 0) throw notFound('Scan');
      await c.query("UPDATE box SET status = 'IN_STOCK' WHERE id = $1 AND status = 'ON_TRUCK'", [r.rows[0].box_id]);   // back on the shelf
      return { ok: true };
    });
  });

  app.post('/loads/:id/cancel', async (req) => {
    requireCap(req, 'dispatch.plan');
    const id = Number((req.params as any).id);
    await ownLoad(req, id);
    return tx(async (c) => {
      await lockOpenLoad(c, id);
      // Nothing has left the warehouse yet, so scans are simply discarded (boxes back on the shelf) and reservations stay.
      await c.query(`UPDATE box SET status = 'IN_STOCK' WHERE status = 'ON_TRUCK' AND id IN
                       (SELECT sc.box_id FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id WHERE ll.load_id = $1)`, [id]);
      await c.query('DELETE FROM load_scan sc USING load_line ll WHERE sc.load_line_id = ll.id AND ll.load_id = $1', [id]);
      await c.query('UPDATE load_line SET load_open = false WHERE load_id = $1', [id]);
      await c.query("UPDATE load SET status = 'CANCELLED', closed_by = $2, closed_at = now() WHERE id = $1", [id, req.user.id]);
      await audit(c, req.user.id, 'CANCEL', 'load', id);
      return { ok: true };
    });
  });

  /**
   * Closes a load: stock leaves the warehouse, reservations are released and invoices are made
   * (R3, R6, R17, R23, R36). Blocked until every line is fully scanned (reduce lines to split).
   * `separate` lists stores that get one invoice per order instead of one combined invoice.
   */
  app.post('/loads/:id/close', async (req) => {
    requireCap(req, 'dispatch.plan');
    const id = Number((req.params as any).id);
    await ownLoad(req, id);
    const { separate } = z.object({ separate: z.array(z.number().int()).default([]) }).parse(req.body ?? {});
    return tx(async (c) => {
      const load = await lockOpenLoad(c, id);
      const lines = await loadLines(c, id);
      if (lines.length === 0) throw new HttpError(400, 'This load is empty');
      const unfinished = lines.filter((l) => l.scanned_qty !== l.planned_qty);
      if (unfinished.length) {
        throw new HttpError(400, `${unfinished.length} line(s) are not fully scanned. Scan them, or reduce them to what was loaded.`,
          unfinished.map((l) => `${l.store}: ${l.item} (MRP ${l.mrp}) ${l.scanned_qty} of ${l.planned_qty}`));
      }
      await lockSkus(c, lines.map((l) => l.sku_id));

      // Stock leaves per batch actually scanned.
      const perBatch = await rows(c, `
        SELECT sc.batch_id, sum(sc.qty)::int AS qty FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id
         WHERE ll.load_id = $1 GROUP BY sc.batch_id ORDER BY sc.batch_id`, [id]);
      for (const p of perBatch) {
        await c.query('SELECT id FROM batch WHERE id = $1 FOR UPDATE', [p.batch_id]);
        await moveStock(c, { batchId: p.batch_id, bucket: 'SELLABLE', qty: -p.qty, reason: 'LOAD_OUT',
          refType: 'load', refId: id, userId: req.user.id });
      }

      // One invoice per store, or per order for stores listed in `separate`.
      const groups = new Map<string, typeof lines>();
      for (const l of lines) {
        const key = separate.includes(l.store_id) ? `${l.store_id}:${l.order_id}` : `${l.store_id}`;
        groups.set(key, [...(groups.get(key) ?? []), l]);
      }
      const today = await todayIst(c);
      const created = [];
      for (const group of groups.values()) {
        const s = await one(c, `SELECT s.*, d.name AS district, a.name AS area FROM store s JOIN district d ON d.id = s.district_id JOIN area a ON a.id = s.area_id WHERE s.id = $1`, [group[0].store_id]);
        const invoiceNo = await nextNumber(c, 'INV', today);
        const total = group.reduce((sum, l) => sum + Math.round(l.planned_qty * l.rate * 100), 0) / 100;
        const inv = await one(c, `
          INSERT INTO invoice (invoice_no, fy, invoice_date, load_id, store_id, store_name, store_address, store_area,
                               store_mobile, store_gstin, district, vehicle_no, driver_name, total, created_by)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING id`,
          [invoiceNo, financialYear(today), today, id, s.id, s.name, s.address, s.area, s.mobile, s.gstin, s.district,
           load.vehicle_no, load.driver_name, total, req.user.id]);
        for (const orderId of new Set(group.map((l) => l.order_id))) {
          await c.query('INSERT INTO invoice_order (invoice_id, order_id) VALUES ($1, $2)', [inv.id, orderId]);
        }
        for (const l of group) {
          const il = await one(c, `
            INSERT INTO invoice_line (invoice_id, order_line_id, sku_id, manufacturer, item_name, packaging, pack, mrp, qty, rate, amount)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
            [inv.id, l.order_line_id, l.sku_id, l.manufacturer, l.item, l.unit, l.content, l.mrp, l.planned_qty, l.rate,
             Math.round(l.planned_qty * l.rate * 100) / 100]);
          await c.query(`INSERT INTO invoice_line_batch (invoice_line_id, batch_id, qty)
                         SELECT $1, batch_id, sum(qty) FROM load_scan WHERE load_line_id = $2 GROUP BY batch_id`, [il.id, l.id]);
          await c.query('UPDATE order_line SET qty_invoiced = qty_invoiced + $2 WHERE id = $1', [l.order_line_id, l.planned_qty]);
        }
        created.push({ id: inv.id, invoice_no: invoiceNo, store: s.name, total });
      }

      // The loaded boxes have left with the truck.
      await c.query(`UPDATE box SET status = 'OUT' WHERE id IN
                       (SELECT sc.box_id FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id WHERE ll.load_id = $1)`, [id]);
      await c.query('UPDATE load_line SET load_open = false WHERE load_id = $1', [id]);
      await c.query("UPDATE load SET status = 'CLOSED', closed_by = $2, closed_at = now() WHERE id = $1", [id, req.user.id]);
      for (const orderId of new Set(lines.map((l) => l.order_id))) await refreshOrderStatus(c, orderId);
      await audit(c, req.user.id, 'CLOSE', 'load', id, { invoices: created.map((i) => i.invoice_no) });
      return { invoices: created };
    });
  });
}
