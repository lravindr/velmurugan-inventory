import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, audit, nextNumber, notFound, one, pool, rows, todayIst, tx, queryFlag } from '../db.js';
import { can, requireCap } from '../auth.js';
import { cancelOrder, editSubmittedOrder, lockOrder } from '../orders.js';

const linesBody = z.object({
  lines: z.array(z.object({ sku_id: z.number().int(), qty: z.number().int().min(0) })).max(500),
});

/** Order header columns shared by the list and detail views. */
const ORDER_COLUMNS = `
  a.id AS area_id, o.id, o.order_no, o.status, o.created_at, o.submitted_at, o.closed_at, o.store_id, o.rep_id,
  s.name AS store, s.rate_tier, s.distance, a.name AS area, d.id AS district_id, d.name AS district,
  u.full_name AS rep,
  coalesce(t.lines, 0)::int AS lines, coalesce(t.boxes, 0)::int AS boxes, coalesce(t.open_boxes, 0)::int AS open_boxes,
  coalesce(t.invoiced_boxes, 0)::int AS invoiced_boxes, coalesce(t.auto_reduced, 0)::int AS auto_reduced,
  coalesce(t.value, 0)::numeric(12,2) AS value,
  (o.status = 'SUBMITTED' AND coalesce(t.open_boxes, 0) > 0
     AND o.submitted_at < now() - make_interval(days => (SELECT value::int FROM setting WHERE key = 'stale_order_days'))) AS stale,
  EXISTS (SELECT 1 FROM order_line l2 JOIN load_line ll ON ll.order_line_id = l2.id JOIN load ld ON ld.id = ll.load_id
           WHERE l2.order_id = o.id AND ld.status <> 'CANCELLED') AS on_load,
  dn.id AS delivery_note_id, dn.load_no AS delivery_note_no, dn.status AS delivery_note_status, dna.full_name AS delivery_agent`;

const ORDER_JOINS = `
  FROM sales_order o JOIN store s ON s.id = o.store_id AND s.active JOIN area a ON a.id = s.area_id JOIN district d ON d.id = s.district_id
  JOIN app_user u ON u.id = o.rep_id
  LEFT JOIN load dn ON dn.order_id = o.id AND dn.status <> 'CANCELLED' LEFT JOIN app_user dna ON dna.id = dn.agent_id
  LEFT JOIN LATERAL (
    SELECT count(*) AS lines, sum(l.qty_ordered - l.qty_cancelled) AS boxes, sum(l.qty_ordered - l.qty_invoiced - l.qty_cancelled) AS open_boxes,
           sum(l.qty_invoiced) AS invoiced_boxes, sum(l.auto_reduced) AS auto_reduced,
           sum((l.qty_ordered - l.qty_cancelled) * coalesce(l.rate_locked,
             CASE s.rate_tier WHEN 1 THEN k.r1 WHEN 2 THEN k.r2 ELSE k.r3 END, 0)) AS value
      FROM order_line l JOIN sku k ON k.id = l.sku_id WHERE l.order_id = o.id) t ON true`;

/** An order the rep may still change: live (not cancelled or invoiced) and without a Delivery Note (R13). */
async function mustBeOpen(c: any, o: any) {
  if (o.status !== 'SUBMITTED') throw new HttpError(409, `This order is ${o.status === 'CLOSED' ? 'invoiced' : 'cancelled'}`);
  const dn = await one(c, "SELECT load_no FROM load WHERE order_id = $1 AND status <> 'CANCELLED'", [o.id]);
  if (dn) throw new HttpError(409, `This order is with the Delivery Agent (Delivery Note ${dn.load_no}); it can't be changed now`);
}

export async function orderRoutes(app: FastifyInstance) {
  // Admins and the Super Admin see everyone's orders; a rep sees only the orders they took (R12).
  const manageAll = (req: any) => can(req, 'orders.all');

  // What a rep can order for a store: rated, active items with stock, at that store's price only.
  app.get('/order-items', async (req) => {
    requireCap(req, 'orders.create');
    const q = z.object({
      store_id: z.coerce.number().int(),
      manufacturer_id: z.coerce.number().int().optional(),
      q: z.string().trim().optional(),
    }).parse(req.query);
    const store = await one(pool, 'SELECT rate_tier FROM store WHERE id = $1 AND active', [q.store_id]);
    if (!store) throw notFound('Store');
    return rows(pool, `
      SELECT s.id AS sku_id, s.mrp, i.id AS item_id, i.name AS item, i.unit, i.content, i.item_group, m.id AS manufacturer_id,
             m.name AS manufacturer, CASE $2::int WHEN 1 THEN s.r1 WHEN 2 THEN s.r2 ELSE s.r3 END AS rate,
             st.physical_qty - st.reserved_qty AS available_qty
        FROM sku s JOIN item i ON i.id = s.item_id JOIN manufacturer m ON m.id = i.manufacturer_id
        JOIN sku_stock st ON st.sku_id = s.id
       WHERE s.r1 IS NOT NULL AND i.active AND m.active AND st.physical_qty - st.reserved_qty > 0
         AND ($1::int IS NULL OR m.id = $1) AND ($3::text IS NULL OR i.name ILIKE '%' || $3 || '%')
       ORDER BY m.name, i.name, s.mrp
       LIMIT 3000`, [q.manufacturer_id ?? null, store.rate_tier, q.q || null]);
  });

  app.get('/orders', async (req) => {
    requireCap(req, 'orders.create');
    const q = z.object({
      status: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['DRAFT', 'SUBMITTED', 'CLOSED', 'CANCELLED', 'OPEN']).optional()),
      store_id: z.coerce.number().int().optional(),
      district_id: z.coerce.number().int().optional(),
      stale: queryFlag.optional(),
      q: z.string().trim().optional(),
    }).parse(req.query);
    // Reps only ever see their own orders (R12).
    const repId = manageAll(req) ? null : req.user.id;
    return rows(pool, `
      SELECT * FROM (SELECT ${ORDER_COLUMNS} ${ORDER_JOINS}
       WHERE ($1::int IS NULL OR o.rep_id = $1)
         AND ($2::text IS NULL OR o.status = $2 OR ($2 = 'OPEN' AND o.status IN ('DRAFT', 'SUBMITTED')))
         AND ($3::int IS NULL OR o.store_id = $3)
         AND ($4::int IS NULL OR s.district_id = $4)
         AND ($5::text IS NULL OR s.name ILIKE '%' || $5 || '%' OR o.order_no ILIKE '%' || $5 || '%')) x
       WHERE ($6::boolean IS NOT TRUE OR x.stale)
       ORDER BY coalesce(x.submitted_at, x.created_at) DESC
       LIMIT 1000`,
      [repId, q.status ?? null, q.store_id ?? null, q.district_id ?? null, q.q || null, q.stale ?? null]);
  });

  // Pending by area (Admin, Super Admin): every order not invoiced yet, oldest first, grouped by its store's area and
  // counted by how far it has got: no Delivery Note, waiting for pickup, being loaded, loaded and to be invoiced.
  app.get('/orders/by-area', async (req) => {
    requireCap(req, 'orders.all');
    const q = z.object({ district_id: z.coerce.number().int().optional() }).parse(req.query);
    const orders = await rows(pool, `SELECT ${ORDER_COLUMNS} ${ORDER_JOINS}
       WHERE o.status = 'SUBMITTED' AND ($1::int IS NULL OR s.district_id = $1)
       ORDER BY d.name, a.name, a.id, o.submitted_at, o.id`, [q.district_id ?? null]);
    const areas = new Map<number, any[]>();
    for (const o of orders) areas.set(o.area_id, [...(areas.get(o.area_id) ?? []), o]);
    return [...areas.values()].map((list) => {
      const n = (f: (o: any) => boolean) => list.filter(f).length;
      return {
        area_id: list[0].area_id, area: list[0].area, district: list[0].district, oldest: list[0].submitted_at,
        stores: new Set(list.map((o) => o.store_id)).size,
        no_note: n((o) => !o.delivery_note_id),
        waiting: n((o) => o.delivery_note_status === 'OPEN' && !o.delivery_agent),
        loading: n((o) => o.delivery_note_status === 'OPEN' && !!o.delivery_agent),
        to_invoice: n((o) => o.delivery_note_status === 'LOADED'),
        units: list.reduce((t, o) => t + o.boxes, 0),
        value: Math.round(list.reduce((t, o) => t + Number(o.value) * 100, 0)) / 100,
        orders: list,
      };
    });
  });

  app.get('/orders/:id', async (req) => {
    requireCap(req, 'orders.create');
    const id = Number((req.params as any).id);
    const o = await one(pool, `SELECT ${ORDER_COLUMNS} ${ORDER_JOINS} WHERE o.id = $1`, [id]);
    if (!o || (!manageAll(req) && o.rep_id !== req.user.id)) throw notFound('Order');
    const lines = await rows(pool, `
      SELECT l.id, l.sku_id, l.qty_ordered, l.qty_invoiced, l.qty_cancelled, l.auto_reduced,
             l.qty_ordered - l.qty_invoiced - l.qty_cancelled AS open_qty,
             coalesce(l.rate_locked, CASE $2::int WHEN 1 THEN k.r1 WHEN 2 THEN k.r2 ELSE k.r3 END) AS rate,
             l.rate_locked IS NOT NULL AS rate_is_locked,
             coalesce((SELECT sum(ll.planned_qty) FROM load_line ll WHERE ll.order_line_id = l.id AND ll.load_open), 0)::int AS on_open_load,
             k.mrp, i.name AS item, i.unit, i.content, m.name AS manufacturer,
             st.physical_qty - st.reserved_qty AS available_qty
        FROM order_line l JOIN sku k ON k.id = l.sku_id JOIN item i ON i.id = k.item_id
        JOIN manufacturer m ON m.id = i.manufacturer_id JOIN sku_stock st ON st.sku_id = k.id
       WHERE l.order_id = $1 ORDER BY m.name, i.name, k.mrp`, [id, o.rate_tier]);
    const invoices = await rows(pool, `
      SELECT DISTINCT v.id, v.invoice_no, v.invoice_date, v.total FROM invoice_order io JOIN invoice v ON v.id = io.invoice_id
       WHERE io.order_id = $1 ORDER BY v.id`, [id]);
    // The rep changes or cancels an order only while it's open: once its Delivery Note exists it's with the Delivery Agent (R13).
    const mine = o.rep_id === req.user.id || manageAll(req);
    const open = o.status === 'SUBMITTED' && !o.delivery_note_id;
    return { ...o, lines, invoices, can_change: mine && open, can_hand_off: mine && open && o.open_boxes > 0,
             can_invoice: mine && o.delivery_note_status === 'LOADED' };
  });

  /**
   * A new order for a store (R2): there are no drafts — the order is live and numbered at once, and every line is
   * reserved the moment it's added, so everyone sees the lower availability straight away.
   */
  app.post('/orders', async (req) => {
    requireCap(req, 'orders.create');
    const b = linesBody.partial().extend({ store_id: z.number().int() }).parse(req.body);
    return tx(async (c) => {
      const store = await one(c, 'SELECT id FROM store WHERE id = $1 AND active', [b.store_id]);
      if (!store) throw new HttpError(400, 'Store not found or inactive');
      const orderNo = await nextNumber(c, 'ORD', await todayIst(c));
      const o = await one(c, `INSERT INTO sales_order (store_id, rep_id, status, order_no, submitted_at)
                              VALUES ($1, $2, 'SUBMITTED', $3, now()) RETURNING id, order_no`, [b.store_id, req.user.id, orderNo]);
      if (b.lines?.length) await editSubmittedOrder(c, await lockOrder(c, o.id, req.user, true), b.lines, req.user.id);
      await audit(c, req.user.id, 'CREATE', 'order', o.id, { store_id: b.store_id, order_no: orderNo });
      return o;
    });
  });

  /**
   * While the order is open (no Delivery Note yet), the rep sets the wanted quantity per item: each increase is
   * reserved at once if free stock allows (else refused), each decrease released at once; 0 removes the line (R2, R13).
   */
  app.put('/orders/:id/lines', async (req) => {
    requireCap(req, 'orders.create');
    const id = Number((req.params as any).id);
    const b = linesBody.parse(req.body);
    return tx(async (c) => {
      const o = await lockOrder(c, id, req.user, manageAll(req));
      await mustBeOpen(c, o);
      await editSubmittedOrder(c, o, b.lines, req.user.id);
      return { ok: true };
    });
  });

  // The rep cancels an open order: everything it reserved is released (R3a). Not once it's with the Delivery Agent.
  app.post('/orders/:id/cancel', async (req) => {
    requireCap(req, 'orders.create');
    const id = Number((req.params as any).id);
    return tx(async (c) => {
      const o = await lockOrder(c, id, req.user, manageAll(req));
      await mustBeOpen(c, o);
      await cancelOrder(c, o, req.user.id);
      return { ok: true };
    });
  });

  /**
   * The rep generates the order's Delivery Note (R3b, R36a): it lists everything still open on the order, and hands
   * the order to the Delivery Agents. The rep can't change or cancel the order after this.
   */
  app.post('/orders/:id/delivery-note', async (req) => {
    requireCap(req, 'orders.create');
    const id = Number((req.params as any).id);
    return tx(async (c) => {
      const o = await lockOrder(c, id, req.user, manageAll(req));
      await mustBeOpen(c, o);
      const lines = await rows(c, `SELECT id, qty_ordered - qty_invoiced - qty_cancelled AS open FROM order_line
                                    WHERE order_id = $1 AND qty_ordered - qty_invoiced - qty_cancelled > 0 ORDER BY id`, [id]);
      if (lines.length === 0) throw new HttpError(400, 'Add at least one item first');
      const store = await one(c, 'SELECT district_id FROM store WHERE id = $1', [o.store_id]);
      const today = await todayIst(c);
      const no = await nextNumber(c, 'DN', today);
      const dn = await one(c, `INSERT INTO load (load_no, load_date, district_id, order_id, created_by)
                               VALUES ($1, $2, $3, $4, $5) RETURNING id, load_no`, [no, today, store.district_id, id, req.user.id]);
      for (const l of lines) await c.query('INSERT INTO load_line (load_id, order_line_id, planned_qty) VALUES ($1, $2, $3)', [dn.id, l.id, l.open]);
      await audit(c, req.user.id, 'DELIVERY_NOTE', 'order', id, { delivery_note: no });
      return dn;
    });
  });

  app.get('/notifications', async (req) => {
    return rows(pool, `SELECT id, message, order_id, created_at, read_at FROM notification
                        WHERE user_id = $1 ORDER BY (read_at IS NULL) DESC, id DESC LIMIT 50`, [req.user.id]);
  });

  app.post('/notifications/read', async (req) => {
    await pool.query('UPDATE notification SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user.id]);
    return { ok: true };
  });
}
