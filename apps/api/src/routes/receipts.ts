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

/** One receipt line: an existing item or a new one, with MRP, expiry and quantity. Cost is not recorded (R19). */
const lineBody = z.object({
    item_id: z.number().int().optional(),
    new_item: newItem.optional(),
    mrp: z.number().positive().multipleOf(0.01),
    expiry: z.string(),
    qty: z.number().int().positive(),
}).refine((l) => (l.item_id === undefined) !== (l.new_item === undefined), 'Each line needs an item, or a new item');

const receiptBody = z.object({
  receipt_date: isoDate,
  manufacturer_id: z.number().int().optional(),
  new_manufacturer: z.object({ name: z.string().trim().min(1, 'Enter the new manufacturer name').transform(upper) }).optional(),
  vehicle_no: z.string().trim().min(1, 'vehicle number is required').transform((s) => s.toUpperCase()),
  // The supplier's invoice number and date are required on every receipt (product owner, Dec 2026).
  supplier_invoice_no: z.string({ required_error: 'enter the supplier invoice number', invalid_type_error: 'enter the supplier invoice number' })
    .trim().min(1, 'enter the supplier invoice number'),
  supplier_invoice_date: z.string({ required_error: 'enter the supplier invoice date', invalid_type_error: 'enter the supplier invoice date' })
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'enter the supplier invoice date'),
  lines: z.array(lineBody).min(1),
})
  .refine((b) => (b.manufacturer_id === undefined) !== (b.new_manufacturer === undefined), 'Choose a manufacturer, or add a new one')
  .refine((b) => !b.new_manufacturer || b.lines.every((l) => l.new_item), 'A new manufacturer has no items yet: every line must be a new item');
type ReceiptBody = z.infer<typeof receiptBody>;

/**
 * Creates any new items the lines name, then posts the receipt. A new item whose name is already used by the
 * same company is refused, so a duplicate isn't created by mistake; two lines with the same new name share one item.
 */
async function postReceipt(c: pg.PoolClient, receivedBy: number, b: ReceiptBody, approvedBy?: number, truck?: any, approved = true) {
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
      // A product is packaging + item name + unit + MRP (rule 18a): the same name with another packaging or unit is a
      // separate item; the same name, packaging and unit with a new MRP is a new product of that item.
      const ni = l.new_item;
      const key = [ni.name, ni.unit, ni.content].map((x) => x.trim().toUpperCase()).join('|');
      itemId = created.get(key);
      if (itemId === undefined) {
        const dup = await one(c, `SELECT id, name, unit, content FROM item WHERE manufacturer_id = $1 AND upper(trim(name)) = $2
                                     AND upper(trim(unit)) = $3 AND upper(trim(content)) = $4 ORDER BY id LIMIT 1`,
          [manufacturerId, ...key.split('|')]);
        const sameMrp = dup && await one(c, 'SELECT 1 FROM sku WHERE item_id = $1 AND mrp = $2', [dup.id, l.mrp]);
        // An earlier part of the same truck created it: this part's units are the same product.
        if (dup && truck?.created_item_ids?.includes(dup.id)) { created.set(key, dup.id); itemId = dup.id; }
        else if (sameMrp) {
          throw new HttpError(400, `Line ${n + 1}: ${dup.name} · ${dup.unit} · ${dup.content} at MRP ${l.mrp} already exists. Choose it from the list instead.`);
        } else if (dup) { created.set(key, dup.id); itemId = dup.id; }   // a new MRP: a new product of the existing item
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
    lines.push({ item_id: itemId!, mrp: l.mrp, expiry: l.expiry, qty: l.qty });
  }
  // The truck's first approved part creates its receipt (and number); later parts add to it.
  const into = truck?.receipt_id ? await one(c, 'SELECT id, receipt_no FROM receipt WHERE id = $1', [truck.receipt_id]) : undefined;
  const receipt = await createReceipt(c, receivedBy, { ...b, manufacturer_id: manufacturerId! }, lines, into, approved);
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

/**
 * Puts the goods into stock as the truck is unloaded (R11b): batch numbers, box codes and labels at once. The boxes wait
 * for the Super Admin, who sets R1/R2/R3 on Approvals and so releases them for reservation — also for a receipt the
 * Super Admin entered themselves, since Approvals is the only place rates are set (product owner, Dec 2026). Each send
 * is one approval record.
 */
async function receiveGoods(c: pg.PoolClient, req: FastifyRequest, body: ReceiptBody, truck?: any) {
  const approved = false;
  const receipt = await postReceipt(c, req.user.id, body, undefined, truck, approved);
  const posted = receipt.batches.map((bt: any) => ({ batch_id: bt.id, qty: bt.qty, first_box: bt.first_box }));
  const r = await one(c,
    `INSERT INTO receipt_request (manufacturer_id, payload, requested_by, truck_id, receipt_id, posted, status, decided_by, decided_at)
     VALUES ((SELECT manufacturer_id FROM receipt WHERE id = $5), $1, $2, $3, $5, $4, $6, CASE WHEN $6 = 'APPROVED' THEN $2::int END,
             CASE WHEN $6 = 'APPROVED' THEN now() END) RETURNING id`,
    [JSON.stringify(body), req.user.id, truck?.id ?? null, JSON.stringify(posted), receipt.id, approved ? 'APPROVED' : 'PENDING']);
  await audit(c, req.user.id, 'RECEIVE', 'receipt_request', r.id, { receipt_id: receipt.id, truck_id: truck?.id ?? null, lines: body.lines.length });
  return { ...receipt, request_id: r.id, pending: !approved, posted: approved, boxes: body.lines.reduce((t, l) => t + l.qty, 0) };
}

async function pendingReceiptRequest(c: pg.PoolClient, id: number) {
  const r = await one(c, 'SELECT * FROM receipt_request WHERE id = $1 FOR UPDATE', [id]);
  if (!r) throw notFound('Receipt request');
  if (r.status !== 'PENDING') throw new HttpError(409, `This receipt was already ${r.status.toLowerCase()}`);
  return r;
}

// A part of a truck (R11e) shows the truck as it is now: its manufacturer may have been created by an earlier part.
const REQUEST_SQL = `
  SELECT rr.id, rr.status, rr.payload, rr.posted, rr.requested_at, rr.decided_at, rr.reject_reason, rr.receipt_id,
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
 * The lines of an approval request as they went into stock (item, MRP, expiry, quantity) plus — for the Super
 * Admin — the item + MRP's current rates, to decide R1/R2/R3.
 */
async function withItemNames(r: any, showRates: boolean) {
  if (!r.posted) return r;
  const lines = await Promise.all(r.posted.map(async (p: any) => {
    const b = await one(pool, `
      SELECT b.sku_id, to_char(b.expiry_month, 'YYYY-MM') AS expiry, s.mrp, s.r1, s.r2, s.r3,
             i.name, i.unit, i.content, i.item_group
        FROM batch b JOIN sku s ON s.id = b.sku_id JOIN item i ON i.id = s.item_id WHERE b.id = $1`, [p.batch_id]);
    return { sku_id: b.sku_id, item: { name: b.name, unit: b.unit, content: b.content, item_group: b.item_group }, mrp: Number(b.mrp),
             expiry: b.expiry, qty: p.qty,
             current: showRates ? { r1: b.r1, r2: b.r2, r3: b.r3 } : undefined };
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
             s.mrp, s.r1 IS NOT NULL AS rated, i.name AS item, i.unit, i.content, mf.name AS manufacturer,
             -- Every unit and where it is now; all of them are labelled with the batch barcode (R29a).
             coalesce((SELECT json_agg(json_build_object('seq', x.seq, 'code', x.code, 'status', x.status) ORDER BY x.seq)
                         FROM box x WHERE x.batch_id = b.id), '[]') AS boxes
        FROM batch b JOIN sku s ON s.id = b.sku_id JOIN item i ON i.id = s.item_id
        JOIN manufacturer mf ON mf.id = i.manufacturer_id
       WHERE b.receipt_id = $1 ORDER BY b.id`, [id]);
    // A truck received in parts (R11e): what each approved part put into stock, so its labels print just those boxes.
    // Labels can be printed at once, so every part is listed, waiting or approved.
    const parts = await rows(pool, `SELECT id, status, requested_at, decided_at, posted FROM receipt_request
                                     WHERE receipt_id = $1 AND posted IS NOT NULL ORDER BY id`, [id]);
    return { ...receipt, batches, parts };
  });

  app.post('/receipts', async (req) => {
    requireCap(req, 'stock.receive');
    const b = receiptBody.parse(req.body);
    // Only Admins and Super Admins group items (R11d).
    if (!can(req, 'items.group')) b.lines = b.lines.map((l) => (l.new_item ? { ...l, new_item: { ...l.new_item, item_group: '' } } : l));
    return tx((c) => receiveGoods(c, req, b));
  });

  app.get('/receipt-requests', async (req) => {
    requireCap(req, 'stock.receive');
    const q = z.object({ status: z.enum(['PENDING', 'DECIDED']).default('PENDING') }).parse(req.query);
    const list = await rows(pool, `${REQUEST_SQL}
       WHERE CASE WHEN $1 = 'DECIDED' THEN rr.status <> 'PENDING' ELSE rr.status = $1 END
         AND ($2::int IS NULL OR rr.requested_by = $2)
       ORDER BY CASE WHEN $1 = 'PENDING' THEN rr.requested_at END, rr.decided_at DESC NULLS LAST LIMIT 300`, [q.status, ownOnly(req)]);
    return Promise.all(list.map((r) => withItemNames(r, can(req, 'rates.manage'))));
  });

  /**
   * Approve (R11b): the Super Admin keeps each line's current R1/R2/R3 or sets new ones — required where the item + MRP
   * has no rates yet — and so releases the boxes for reservation. This is the only place rates are set or changed. The goods are already in stock and labelled, so nothing else changes.
   */
  app.post('/receipt-requests/:id/approve', async (req) => {
    requireCap(req, 'items.manage');
    const id = Number((req.params as any).id);
    const money = z.number().positive().multipleOf(0.01);
    const b = z.object({ lines: z.array(z.object({
      index: z.number().int().min(0), rates: z.object({ r1: money, r2: money, r3: money }).optional(),
    })).default([]) }).parse(req.body ?? {});
    for (const f of b.lines) {
      const err = f.rates && rateOrderError(f.rates.r1, f.rates.r2, f.rates.r3);
      if (err) throw new HttpError(400, `Line ${f.index + 1}: ${err}`);
    }
    return tx(async (c) => {
      const r = await pendingReceiptRequest(c, id);
      if (!r.posted) throw new HttpError(409, 'This receipt was entered before units were labelled at unloading; enter it again');
      for (const [n, p] of (r.posted as any[]).entries()) {
        const { sku_id } = await one(c, 'SELECT sku_id FROM batch WHERE id = $1', [p.batch_id]);
        const rates = b.lines.find((f) => f.index === n)?.rates;
        if (rates) await setRates(c, sku_id, rates, req.user.id);
        else if ((await one(c, 'SELECT r1 FROM sku WHERE id = $1', [sku_id])).r1 === null) {
          throw new HttpError(400, `Line ${n + 1}: set R1/R2/R3 — this item + MRP has no rates yet`);
        }
        await c.query('UPDATE box SET approved = true WHERE batch_id = $1 AND seq >= $2 AND seq < $2 + $3',
          [p.batch_id, p.first_box ?? 1, p.qty]);
      }
      await c.query("UPDATE receipt_request SET status = 'APPROVED', decided_by = $2, decided_at = now() WHERE id = $1", [id, req.user.id]);
      await audit(c, req.user.id, 'APPROVE_RECEIPT', 'receipt_request', id, { receipt_id: r.receipt_id, rates: b.lines });
      const rc = await one(c, 'SELECT id, receipt_no FROM receipt WHERE id = $1', [r.receipt_id]);
      return { ok: true, ...rc };
    });
  });

  // ---------- Trucks received in parts (R11e) ----------

  const truckHeaderBody = z.object({
    receipt_date: isoDate,
    manufacturer_id: z.number().int().optional(),
    new_manufacturer: z.object({ name: z.string().trim().min(1, 'Enter the new manufacturer name').transform(upper) }).optional(),
    vehicle_no: z.string().trim().min(1, 'vehicle number is required').transform((v) => v.toUpperCase()),
    // The supplier's invoice number and date are required on every receipt (product owner, Dec 2026).
    supplier_invoice_no: z.string({ required_error: 'enter the supplier invoice number', invalid_type_error: 'enter the supplier invoice number' })
      .trim().min(1, 'enter the supplier invoice number'),
    supplier_invoice_date: z.string({ required_error: 'enter the supplier invoice date', invalid_type_error: 'enter the supplier invoice date' })
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'enter the supplier invoice date'),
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

  /** One part of a truck: into stock and labelled now; released for reservation when the Super Admin approves it. */
  async function sendPart(req: FastifyRequest, truckId: number, rawLines: unknown) {
    let { lines } = partBody.parse({ lines: rawLines });
    if (!can(req, 'items.group')) lines = lines.map((l) => (l.new_item ? { ...l, new_item: { ...l.new_item, item_group: '' } } : l));
    return tx(async (c) => {
      const t = await openTruck(c, req, truckId);
      return receiveGoods(c, req, receiptBody.parse({ ...truckHeader(t), lines }), t);
    });
  }

  // A truck has arrived: its header is entered once; lines follow in parts.
  app.post('/trucks', async (req) => {
    requireCap(req, 'stock.receive');
    const h = truckHeaderBody.parse(req.body);
    if (h.receipt_date > await todayIst(pool)) throw new HttpError(400, 'Receipt date cannot be in the future');
    if (h.supplier_invoice_date && h.supplier_invoice_date > h.receipt_date) throw new HttpError(400, 'The supplier invoice date can\'t be after the receiving date');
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
