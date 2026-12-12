import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type pg from 'pg';
import { HttpError, audit, notFound, one, pool, rows, todayIst, tx } from '../db.js';
import { can, requireCap } from '../auth.js';
import { createReceipt, type ReceiptLine } from '../receiving.js';
import { rateOrderError, setRates } from './items.js';

const upper = (s: string) => s.toUpperCase();
const newItem = z.object({
  name: z.string().trim().min(1, 'Enter the new item name'),
  unit: z.string().trim().min(1).default('BOX').transform(upper),
  content: z.string().trim().default('').transform(upper),
  // Grouping is the Admins' job (R11d): a Receiving Agent's new item arrives without a group.
  item_group: z.string().trim().default(''),
});

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date');

/** One receipt line: an existing item or a new one, with MRP, expiry, boxes and cost. */
const lineBody = z.object({
    item_id: z.number().int().optional(),
    new_item: newItem.optional(),
    mrp: z.number().positive().multipleOf(0.01),
    expiry: z.string(),
    qty: z.number().int().positive(),
    // The Receiving Agent enters the cost of every line (R19).
    cost_per_box: z.number({ required_error: 'enter the cost per box', invalid_type_error: 'enter the cost per box' }).min(0).multipleOf(0.01),
}).refine((l) => (l.item_id === undefined) !== (l.new_item === undefined), 'Each line needs an item, or a new item');

const receiptBody = z.object({
  receipt_date: isoDate,
  manufacturer_id: z.number().int().optional(),
  new_manufacturer: z.object({ name: z.string().trim().min(1, 'Enter the new manufacturer name').transform(upper) }).optional(),
  vehicle_no: z.string().trim().min(1, 'vehicle number is required').transform((s) => s.toUpperCase()),
  supplier_invoice_no: z.string().trim().nullable().optional(),
  supplier_invoice_date: isoDate.nullable().optional(),
  lines: z.array(lineBody).min(1),
})
  .refine((b) => (b.manufacturer_id === undefined) !== (b.new_manufacturer === undefined), 'Choose a manufacturer, or add a new one')
  .refine((b) => !b.new_manufacturer || b.lines.every((l) => l.new_item), 'A new manufacturer has no items yet: every line must be a new item');
type ReceiptBody = z.infer<typeof receiptBody>;

/**
 * Creates any new items the lines name, then posts the receipt. A new item whose name is already used by the
 * same company is refused, so a duplicate isn't created by mistake; two lines with the same new name share one item.
 */
async function postReceipt(c: pg.PoolClient, receivedBy: number, b: ReceiptBody, approvedBy?: number, truck?: any) {
  let manufacturerId = b.manufacturer_id;
  if (b.new_manufacturer) {
    const dup = await one(c, 'SELECT name FROM manufacturer WHERE upper(name) = $1', [b.new_manufacturer.name]);
    if (dup) throw new HttpError(400, `${dup.name} already exists. Choose it from the manufacturer list instead.`);
    const m = await one(c, 'INSERT INTO manufacturer (name) VALUES ($1) RETURNING id', [b.new_manufacturer.name]);
    await audit(c, approvedBy ?? receivedBy, 'CREATE', 'manufacturer', m.id, { ...b.new_manufacturer, via: 'receipt' });
    manufacturerId = m.id;
  }
  // A part of a truck (R11e): the truck now has its manufacturer, for every later part.
  if (truck && truck.manufacturer_id !== manufacturerId) {
    await c.query('UPDATE truck SET manufacturer_id = $2, new_manufacturer = NULL WHERE id = $1', [truck.id, manufacturerId]);
    truck.manufacturer_id = manufacturerId;
  }
  const created = new Map<string, number>();
  const lines: ReceiptLine[] = [];
  for (const [n, l] of b.lines.entries()) {
    let itemId = l.item_id;
    if (l.new_item) {
      const key = l.new_item.name.toUpperCase();
      itemId = created.get(key);
      if (itemId === undefined) {
        const dup = await one(c, 'SELECT id, name FROM item WHERE manufacturer_id = $1 AND upper(name) = $2', [manufacturerId, key]);
        // An earlier part of the same truck created it: this part's boxes are the same item.
        if (dup && truck?.created_item_ids?.includes(dup.id)) { created.set(key, dup.id); itemId = dup.id; }
        else if (dup) throw new HttpError(400, `Line ${n + 1}: ${dup.name} already exists for this company. Choose it from the list instead.`);
      }
      if (itemId === undefined) {
        const it = await one(c,
          `INSERT INTO item (manufacturer_id, name, unit, content, item_group) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [manufacturerId, l.new_item.name, l.new_item.unit, l.new_item.content, l.new_item.item_group]);
        await audit(c, approvedBy ?? receivedBy, 'CREATE', 'item', it.id, { ...l.new_item, manufacturer_id: manufacturerId, via: 'receipt' });
        created.set(key, it.id);
        itemId = it.id;
        if (truck) {
          await c.query('UPDATE truck SET created_item_ids = array_append(created_item_ids, $2) WHERE id = $1', [truck.id, it.id]);
          truck.created_item_ids = [...(truck.created_item_ids ?? []), it.id];
        }
      }
    }
    lines.push({ item_id: itemId!, mrp: l.mrp, expiry: l.expiry, qty: l.qty, cost_per_box: l.cost_per_box ?? null });
  }
  // The truck's first approved part creates its receipt (and number); later parts add to it.
  const into = truck?.receipt_id ? await one(c, 'SELECT id, receipt_no FROM receipt WHERE id = $1', [truck.receipt_id]) : undefined;
  const receipt = await createReceipt(c, receivedBy, { ...b, manufacturer_id: manufacturerId! }, lines, into);
  if (truck && !truck.receipt_id) {
    await c.query('UPDATE truck SET receipt_id = $2 WHERE id = $1', [truck.id, receipt.id]);
    truck.receipt_id = receipt.id;
  }
  return receipt;
}

/** The header a truck's parts are received under (R11e). */
const truckHeader = (t: any) => ({
  receipt_date: typeof t.receipt_date === 'string' ? t.receipt_date : t.receipt_date.toISOString().slice(0, 10),
  vehicle_no: t.vehicle_no, supplier_invoice_no: t.supplier_invoice_no, supplier_invoice_date: t.supplier_invoice_date,
  ...(t.manufacturer_id ? { manufacturer_id: t.manufacturer_id } : { new_manufacturer: { name: t.new_manufacturer } }),
});

/** Runs the posting and rolls it back: catches every mistake (past expiry, wrong company, duplicate name) up front. */
class DryRun extends Error {}
async function checkReceipt(userId: number, b: ReceiptBody, truckId?: number) {
  try {
    await tx(async (c) => {
      const truck = truckId ? await one(c, 'SELECT * FROM truck WHERE id = $1 FOR UPDATE', [truckId]) : undefined;
      await postReceipt(c, userId, b, undefined, truck);
      throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
}

async function pendingReceiptRequest(c: pg.PoolClient, id: number) {
  const r = await one(c, 'SELECT * FROM receipt_request WHERE id = $1 FOR UPDATE', [id]);
  if (!r) throw notFound('Receipt request');
  if (r.status !== 'PENDING') throw new HttpError(409, `This receipt was already ${r.status.toLowerCase()}`);
  return r;
}

// A part of a truck (R11e) shows the truck as it is now: its manufacturer may have been created by an earlier part.
const REQUEST_SQL = `
  SELECT rr.id, rr.status, rr.payload, rr.requested_at, rr.decided_at, rr.reject_reason, rr.receipt_id,
         rr.requested_by AS requested_by_id, rq.full_name AS requested_by, dc.full_name AS decided_by,
         coalesce(tk.manufacturer_id, rr.manufacturer_id) AS manufacturer_id,
         coalesce(m.name, tk.new_manufacturer, rr.payload->'new_manufacturer'->>'name') AS manufacturer,
         CASE WHEN tk.id IS NOT NULL THEN tk.manufacturer_id IS NULL ELSE rr.payload ? 'new_manufacturer' END AS new_manufacturer,
         coalesce(rc.receipt_no, trc.receipt_no) AS receipt_no, rr.truck_id,
         CASE WHEN tk.id IS NOT NULL THEN (SELECT count(*) FROM receipt_request x WHERE x.truck_id = rr.truck_id AND x.id <= rr.id)::int END AS part_no,
         tk.status AS truck_status
    FROM receipt_request rr LEFT JOIN truck tk ON tk.id = rr.truck_id
    LEFT JOIN manufacturer m ON m.id = coalesce(tk.manufacturer_id, rr.manufacturer_id)
    JOIN app_user rq ON rq.id = rr.requested_by LEFT JOIN app_user dc ON dc.id = rr.decided_by
    LEFT JOIN receipt rc ON rc.id = rr.receipt_id LEFT JOIN receipt trc ON trc.id = tk.receipt_id`;

/**
 * Adds item names to a stored request's lines so the approver sees what each line is, plus — for the Super Admin —
 * the item + MRP's current rates and the last cost paid, to decide whether rates need changing.
 */
async function withItemNames(r: any, showCost: boolean, showRates: boolean) {
  const ids = r.payload.lines.map((l: any) => l.item_id).filter((x: any) => x !== undefined && x !== null);
  const items = ids.length ? await rows(pool, 'SELECT id, name, unit, content, item_group FROM item WHERE id = ANY($1)', [ids]) : [];
  const byId = new Map(items.map((i: any) => [i.id, i]));
  const lines = await Promise.all(r.payload.lines.map(async (l: any) => {
    const sku = showRates && l.item_id ? await one(pool, `
      SELECT s.r1, s.r2, s.r3,
             (SELECT b.cost_per_box FROM batch b WHERE b.sku_id = s.id AND b.cost_per_box IS NOT NULL ORDER BY b.id DESC LIMIT 1) AS last_cost
        FROM sku s WHERE s.item_id = $1 AND s.mrp = $2`, [l.item_id, l.mrp]) : null;
    return { ...l, item: l.item_id ? byId.get(l.item_id) ?? null : null, cost_per_box: showCost ? l.cost_per_box ?? null : undefined,
             current: showRates ? { r1: sku?.r1 ?? null, r2: sku?.r2 ?? null, r3: sku?.r3 ?? null, last_cost: sku?.last_cost ?? null } : undefined };
  }));
  return { ...r, payload: { ...r.payload, lines } };
}

/** A Receiving Agent sees only the receipts they entered; the Super Admin sees everyone's. */
const ownOnly = (req: FastifyRequest) => (can(req, 'stock.view') ? null : req.user.id);

export async function receiptRoutes(app: FastifyInstance) {
  app.get('/receipts', async (req) => {
    requireCap(req, 'stock.view', 'stock.receive');
    const q = z.object({ from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
    return rows(pool, `
      SELECT r.id, r.receipt_no, r.receipt_date, r.vehicle_no, r.supplier_invoice_no, r.supplier_invoice_date,
             r.is_opening, m.name AS manufacturer, u.full_name AS received_by, r.created_at,
             count(b.id)::int AS lines, coalesce(sum(b.received_qty), 0)::int AS boxes
        FROM receipt r LEFT JOIN manufacturer m ON m.id = r.manufacturer_id
        JOIN app_user u ON u.id = r.created_by
        LEFT JOIN batch b ON b.receipt_id = r.id
       WHERE ($1::date IS NULL OR r.receipt_date >= $1) AND ($2::date IS NULL OR r.receipt_date <= $2)
         AND ($3::int IS NULL OR r.created_by = $3)
       GROUP BY r.id, m.name, u.full_name
       ORDER BY r.id DESC LIMIT 500`, [q.from ?? null, q.to ?? null, ownOnly(req)]);
  });

  app.get('/receipts/:id', async (req) => {
    requireCap(req, 'stock.view', 'stock.receive');
    const id = Number((req.params as any).id);
    const receipt = await one(pool, `
      SELECT r.*, m.name AS manufacturer, u.full_name AS received_by
        FROM receipt r LEFT JOIN manufacturer m ON m.id = r.manufacturer_id JOIN app_user u ON u.id = r.created_by
       WHERE r.id = $1 AND ($2::int IS NULL OR r.created_by = $2)`, [id, ownOnly(req)]);
    if (!receipt) throw notFound('Receipt');
    const batches = await rows(pool, `
      SELECT b.id, b.barcode, to_char(b.expiry_month, 'MM/YYYY') AS expiry, b.received_qty, b.sellable_qty,
             CASE WHEN $2 THEN b.cost_per_box END AS cost_per_box,
             s.mrp, s.r1 IS NOT NULL AS rated, i.name AS item, i.unit, i.content, mf.name AS manufacturer,
             -- Every box's own label code (R29a), and where it is now.
             coalesce((SELECT json_agg(json_build_object('seq', x.seq, 'code', x.code, 'status', x.status) ORDER BY x.seq)
                         FROM box x WHERE x.batch_id = b.id), '[]') AS boxes
        FROM batch b JOIN sku s ON s.id = b.sku_id JOIN item i ON i.id = s.item_id
        JOIN manufacturer mf ON mf.id = i.manufacturer_id
       WHERE b.receipt_id = $1 ORDER BY b.id`, [id, can(req, 'cost.view')]);
    // A truck received in parts (R11e): what each approved part put into stock, so its labels print just those boxes.
    const parts = await rows(pool, `SELECT id, decided_at, posted FROM receipt_request
                                     WHERE receipt_id = $1 AND status = 'APPROVED' AND posted IS NOT NULL ORDER BY decided_at, id`, [id]);
    return { ...receipt, batches, parts };
  });

  app.post('/receipts', async (req) => {
    requireCap(req, 'stock.receive');
    const b = receiptBody.parse(req.body);
    // Only Admins and Super Admins group items (R11d).
    if (!can(req, 'items.group')) b.lines = b.lines.map((l) => (l.new_item ? { ...l, new_item: { ...l.new_item, item_group: '' } } : l));
    // Every receipt waits, whole, for a Super Admin (R11b): until then there is no stock, barcode or label.
    // A Super Admin's own receipts post at once.
    if (!can(req, 'items.manage')) {
      await checkReceipt(req.user.id, b);
      const r = await one(pool,
        `INSERT INTO receipt_request (manufacturer_id, payload, requested_by) VALUES ($1, $2, $3) RETURNING id`,
        [b.manufacturer_id ?? null, JSON.stringify(b), req.user.id]);
      await audit(pool, req.user.id, 'REQUEST_RECEIPT', 'receipt_request', r.id, b);
      return { pending: true, request_id: r.id };
    }
    return tx((c) => postReceipt(c, req.user.id, b));
  });

  app.get('/receipt-requests', async (req) => {
    requireCap(req, 'stock.receive');
    const q = z.object({ status: z.enum(['PENDING', 'DECIDED']).default('PENDING') }).parse(req.query);
    const list = await rows(pool, `${REQUEST_SQL}
       WHERE CASE WHEN $1 = 'DECIDED' THEN rr.status <> 'PENDING' ELSE rr.status = $1 END
         AND ($2::int IS NULL OR rr.requested_by = $2)
       ORDER BY CASE WHEN $1 = 'PENDING' THEN rr.requested_at END, rr.decided_at DESC NULLS LAST LIMIT 300`, [q.status, ownOnly(req)]);
    // The receiver sees the cost they typed; cost elsewhere stays with the admins (R19).
    return Promise.all(list.map((r) => withItemNames(r, can(req, 'cost.view') || r.requested_by_id === req.user.id, can(req, 'rates.manage'))));
  });

  /**
   * Approve: a Super Admin may first correct a new item (name, unit, content, group) or, when it turns out to be an
   * item that already exists, point the line at that item instead, and may set R1/R2/R3 for any line's item + MRP
   * (e.g. when the cost has changed). The receipt is posted in the receiver's name.
   */
  app.post('/receipt-requests/:id/approve', async (req) => {
    requireCap(req, 'items.manage');
    const id = Number((req.params as any).id);
    const b = z.object({ manufacturer_id: z.number().int().optional(), new_manufacturer: z.object({ name: z.string().trim().min(1).transform(upper) }).optional(), lines: z.array(z.object({
      index: z.number().int().min(0), item_id: z.number().int().optional(), new_item: newItem.optional(),
      rates: z.object({ r1: z.number().positive().multipleOf(0.01), r2: z.number().positive().multipleOf(0.01), r3: z.number().positive().multipleOf(0.01) }).optional(),
    })).default([]) }).parse(req.body ?? {});
    for (const f of b.lines) {
      const err = f.rates && rateOrderError(f.rates.r1, f.rates.r2, f.rates.r3);
      if (err) throw new HttpError(400, `Line ${f.index + 1}: ${err}`);
    }
    return tx(async (c) => {
      const r = await pendingReceiptRequest(c, id);
      // A part of a truck is received under the truck's header as it is now (its manufacturer may have been created
      // by an earlier part); a one-off receipt carries its own header.
      const truck = r.truck_id ? await one(c, 'SELECT * FROM truck WHERE id = $1 FOR UPDATE', [r.truck_id]) : undefined;
      const body = receiptBody.parse(truck ? { ...truckHeader(truck), lines: r.payload.lines } : r.payload);
      // A new manufacturer can be corrected, or turn out to be one we already have.
      if (body.new_manufacturer && b.manufacturer_id !== undefined) { body.manufacturer_id = b.manufacturer_id; delete body.new_manufacturer; }
      else if (body.new_manufacturer && b.new_manufacturer) body.new_manufacturer = b.new_manufacturer;
      for (const fix of b.lines) {
        const line = body.lines[fix.index];
        if (!line) throw new HttpError(400, `There is no line ${fix.index + 1}`);
        if (fix.item_id === undefined && !fix.new_item) continue;
        if (!line.new_item) throw new HttpError(400, `Line ${fix.index + 1} is not a new item`);
        if (fix.item_id !== undefined) { line.item_id = fix.item_id; delete line.new_item; }
        else if (fix.new_item) line.new_item = fix.new_item;
      }
      const receipt = await postReceipt(c, r.requested_by, body, req.user.id, truck);
      for (const fix of b.lines.filter((f) => f.rates)) await setRates(c, receipt.batches[fix.index].sku_id, fix.rates!, req.user.id);
      receipt.batches.forEach((bt: any, n: number) => { if (b.lines.some((f) => f.index === n && f.rates)) bt.needs_rates = false; });
      await c.query(`UPDATE receipt_request SET status = 'APPROVED', decided_by = $2, decided_at = now(), receipt_id = $3, payload = $4,
                             manufacturer_id = (SELECT manufacturer_id FROM receipt WHERE id = $3), posted = $5 WHERE id = $1`,
        [id, req.user.id, receipt.id, JSON.stringify(body), JSON.stringify(receipt.batches.map((bt: any) => ({ batch_id: bt.id, qty: bt.qty, first_box: bt.first_box })))]);
      await audit(c, req.user.id, 'APPROVE_RECEIPT', 'receipt_request', id, { receipt_id: receipt.id, fixes: b.lines });
      return receipt;
    });
  });

  app.post('/receipt-requests/:id/reject', async (req) => {
    requireCap(req, 'items.manage');
    const id = Number((req.params as any).id);
    const b = z.object({ reason: z.string().trim().min(1, 'Give a reason for rejecting') }).parse(req.body);
    return tx(async (c) => {
      await pendingReceiptRequest(c, id);
      await c.query("UPDATE receipt_request SET status = 'REJECTED', decided_by = $2, decided_at = now(), reject_reason = $3 WHERE id = $1",
        [id, req.user.id, b.reason]);
      await audit(c, req.user.id, 'REJECT_RECEIPT', 'receipt_request', id, { reason: b.reason });
      return { ok: true };
    });
  });

  // The person who entered it can withdraw it (e.g. to fix a mistake and enter it again).
  app.post('/receipt-requests/:id/withdraw', async (req) => {
    requireCap(req, 'stock.receive');
    const id = Number((req.params as any).id);
    return tx(async (c) => {
      const r = await pendingReceiptRequest(c, id);
      if (r.requested_by !== req.user.id && !can(req, 'items.manage')) throw new HttpError(403, 'Only the person who entered it can withdraw it');
      await c.query("UPDATE receipt_request SET status = 'WITHDRAWN', decided_by = $2, decided_at = now() WHERE id = $1", [id, req.user.id]);
      await audit(c, req.user.id, 'WITHDRAW_RECEIPT', 'receipt_request', id, {});
      return { ok: true };
    });
  });

  // ---------- Trucks received in parts (R11e) ----------

  const truckHeaderBody = z.object({
    receipt_date: isoDate,
    manufacturer_id: z.number().int().optional(),
    new_manufacturer: z.object({ name: z.string().trim().min(1, 'Enter the new manufacturer name').transform(upper) }).optional(),
    vehicle_no: z.string().trim().min(1, 'vehicle number is required').transform((v) => v.toUpperCase()),
    supplier_invoice_no: z.string().trim().nullable().optional(),
    supplier_invoice_date: isoDate.nullable().optional(),
  }).refine((b) => (b.manufacturer_id === undefined) !== (b.new_manufacturer === undefined), 'Choose a manufacturer, or add a new one');
  const partBody = z.object({ lines: z.array(lineBody).min(1, 'Add at least one line') });

  /** The open truck, locked; only the person who entered it (or a Super Admin) adds to it. */
  async function openTruck(c: pg.PoolClient, req: FastifyRequest, id: number) {
    if (!Number.isInteger(id)) throw notFound('Truck');
    const t = await one(c, 'SELECT * FROM truck WHERE id = $1 FOR UPDATE', [id]);
    if (!t || (t.created_by !== req.user.id && !can(req, 'items.manage'))) throw notFound('Truck');
    if (t.status !== 'OPEN') throw new HttpError(409, 'This truck is already done');
    return t;
  }

  /**
   * Sends some of a truck's lines for approval as one part. A Super Admin's own parts go into stock at once.
   * Mistakes (past expiry, wrong company, duplicate name) are caught here, not at approval.
   */
  async function sendPart(req: FastifyRequest, truckId: number, rawLines: unknown) {
    let { lines } = partBody.parse({ lines: rawLines });
    if (!can(req, 'items.group')) lines = lines.map((l) => (l.new_item ? { ...l, new_item: { ...l.new_item, item_group: '' } } : l));
    const truck = await tx((c) => openTruck(c, req, truckId));
    const body = receiptBody.parse({ ...truckHeader(truck), lines });
    if (can(req, 'items.manage')) {
      return tx(async (c) => {
        const t = await openTruck(c, req, truckId);
        const receipt = await postReceipt(c, req.user.id, body, req.user.id, t);
        await c.query(`INSERT INTO receipt_request (manufacturer_id, payload, requested_by, truck_id, status, decided_by, decided_at, receipt_id, posted)
                       VALUES ($1, $2, $3, $4, 'APPROVED', $3, now(), $5, $6)`,
          [t.manufacturer_id, JSON.stringify(body), req.user.id, t.id, receipt.id,
           JSON.stringify(receipt.batches.map((bt: any) => ({ batch_id: bt.id, qty: bt.qty, first_box: bt.first_box })))]);
        return { posted: true, ...receipt };
      });
    }
    await checkReceipt(req.user.id, body, truckId);
    const r = await one(pool,
      `INSERT INTO receipt_request (manufacturer_id, payload, requested_by, truck_id) VALUES ($1, $2, $3, $4) RETURNING id`,
      [truck.manufacturer_id, JSON.stringify(body), req.user.id, truckId]);
    await audit(pool, req.user.id, 'REQUEST_RECEIPT', 'receipt_request', r.id, { truck_id: truckId, lines: body.lines.length });
    return { pending: true, request_id: r.id };
  }

  // A truck has arrived: its header is entered once; lines follow in parts.
  app.post('/trucks', async (req) => {
    requireCap(req, 'stock.receive');
    const h = truckHeaderBody.parse(req.body);
    if (h.receipt_date > await todayIst(pool)) throw new HttpError(400, 'Receipt date cannot be in the future');
    if (h.manufacturer_id) {
      const m = await one(pool, 'SELECT active FROM manufacturer WHERE id = $1', [h.manufacturer_id]);
      if (!m?.active) throw new HttpError(400, 'Choose an active manufacturer');
    } else {
      const dup = await one(pool, 'SELECT name FROM manufacturer WHERE upper(name) = $1', [h.new_manufacturer!.name]);
      if (dup) throw new HttpError(400, `${dup.name} already exists. Choose it from the manufacturer list instead.`);
    }
    // Vehicle + date is the delivery (a truck never comes twice in a day): the same again continues the open truck.
    const same = await one(pool, `SELECT t.id, t.status, t.created_by, u.full_name FROM truck t JOIN app_user u ON u.id = t.created_by
                                   WHERE upper(t.vehicle_no) = $1 AND t.receipt_date = $2`, [h.vehicle_no, h.receipt_date]);
    if (same) {
      if (same.status !== 'OPEN') throw new HttpError(409, `${h.vehicle_no} was already received and closed on that day`);
      if (same.created_by !== req.user.id && !can(req, 'items.manage')) throw new HttpError(409, `${h.vehicle_no} is being received by ${same.full_name}`);
      return { id: same.id, continued: true };
    }
    const t = await one(pool,
      `INSERT INTO truck (receipt_date, manufacturer_id, new_manufacturer, vehicle_no, supplier_invoice_no, supplier_invoice_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [h.receipt_date, h.manufacturer_id ?? null, h.new_manufacturer?.name ?? null, h.vehicle_no, h.supplier_invoice_no || null,
       h.supplier_invoice_date || null, req.user.id]);
    await audit(pool, req.user.id, 'TRUCK_ARRIVED', 'truck', t.id, h);
    return t;
  });

  // The Receiving Agent's open trucks, with the parts sent so far.
  app.get('/trucks', async (req) => {
    requireCap(req, 'stock.receive');
    return rows(pool, `
      SELECT t.id, t.receipt_date, t.vehicle_no, t.supplier_invoice_no, t.supplier_invoice_date, t.status, t.manufacturer_id,
             coalesce(m.name, t.new_manufacturer) AS manufacturer, t.manufacturer_id IS NULL AS new_manufacturer, rc.receipt_no, t.receipt_id,
             coalesce((SELECT json_agg(json_build_object('id', rr.id, 'status', rr.status, 'lines', jsonb_array_length(rr.payload->'lines'),
                        'boxes', (SELECT sum((l->>'qty')::int) FROM jsonb_array_elements(rr.payload->'lines') l),
                        'requested_at', rr.requested_at, 'reject_reason', rr.reject_reason) ORDER BY rr.id)
                         FROM receipt_request rr WHERE rr.truck_id = t.id), '[]') AS parts
        FROM truck t LEFT JOIN manufacturer m ON m.id = t.manufacturer_id LEFT JOIN receipt rc ON rc.id = t.receipt_id
       WHERE t.status = 'OPEN' AND t.created_by = $1
       ORDER BY t.id DESC`, [req.user.id]);
  });

  app.post('/trucks/:id/parts', async (req) => {
    requireCap(req, 'stock.receive');
    return sendPart(req, Number((req.params as any).id), (req.body as any)?.lines);
  });

  // Fully unloaded: any lines not yet sent go as a last part, and the truck closes.
  app.post('/trucks/:id/done', async (req) => {
    requireCap(req, 'stock.receive');
    const id = Number((req.params as any).id);
    const lines = (req.body as any)?.lines ?? [];
    const sent = lines.length ? await sendPart(req, id, lines) : null;
    return tx(async (c) => {
      const t = await openTruck(c, req, id);
      const parts = await one(c, 'SELECT count(*)::int AS n FROM receipt_request WHERE truck_id = $1', [id]);
      if (parts.n === 0) {   // nothing was ever received on it
        await c.query('DELETE FROM truck WHERE id = $1', [id]);
        return { deleted: true };
      }
      await c.query("UPDATE truck SET status = 'DONE', done_at = now() WHERE id = $1", [t.id]);
      await audit(c, req.user.id, 'TRUCK_DONE', 'truck', t.id, { parts: parts.n });
      return { done: true, last_part: sent };
    });
  });
}
