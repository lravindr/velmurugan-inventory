import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { HttpError, audit, financialYear, nextNumber, notFound, one, pool, rows, todayIst, tx } from '../db.js';
import { can, requireCap } from '../auth.js';
import { refuseOldLabel } from './dispatch.js';

/**
 * Boxes of an invoice line still returnable: invoiced − already returned. A received credit
 * note counts what actually arrived; a recorded (not yet received) one counts what it expects.
 */
const RETURNED_SQL = `
  coalesce((SELECT sum(CASE WHEN cn.status = 'RECEIVED' THEN rl.received_qty ELSE rl.qty END)
              FROM return_line rl JOIN credit_note cn ON cn.id = rl.credit_note_id
             WHERE rl.invoice_line_id = il.id AND cn.status <> 'CANCELLED'), 0)::int`;

export async function returnedByLine(db: pg.Pool | pg.PoolClient, invoiceId: number) {
  return rows(db, `SELECT il.id, il.qty, ${RETURNED_SQL} AS returned_qty FROM invoice_line il WHERE il.invoice_id = $1`, [invoiceId]);
}

/**
 * Who sees Return invoices: the Admin and Super Admin see and print them all (returns.view) — they pay them. A Receiving
 * Agent has no list: only the Return invoice they just took, on the day they took it, to print and hand to the Admin.
 */
const ownToday = (req: FastifyRequest) => (can(req, 'returns.view') ? null : req.user.id);

export async function returnRoutes(app: FastifyInstance) {
  /**
   * A return, in one step (R16, product owner Dec 2026): returned goods are always bad. The Receiving Agent opens the
   * store's invoice and scans every returned unit's label (the batch barcode, one scan = one unit, R29a); units whose
   * label is missing are counted by item. Each unit must be of a batch that went out on that invoice, up to what was
   * invoiced less what came back before. Everything is written off, and a numbered **return invoice** is created at
   * once: the store is paid that amount in cash, at the invoice rate.
   */
  app.post('/returns', async (req) => {
    requireCap(req, 'returns.receive');
    const b = z.object({
      invoice_id: z.number().int(),
      note: z.string().trim().default(''),
      scans: z.array(z.string().trim().min(1)).default([]),
      no_label: z.array(z.object({ invoice_line_id: z.number().int(), qty: z.number().int().positive() })).default([]),
    }).refine((x) => x.scans.length + x.no_label.length > 0, 'Scan at least one returned unit').parse(req.body);
    return tx(async (c) => {
      // Locking the invoice serialises returns against it, so two can't over-return the same line.
      const inv = await one(c, 'SELECT id, store_id FROM invoice WHERE id = $1 FOR UPDATE', [b.invoice_id]);
      if (!inv) throw notFound('Invoice');
      const lines = (await rows(c, `
        SELECT il.id, il.sku_id, il.order_line_id, il.item_name, il.mrp, il.qty, il.rate, ${RETURNED_SQL} AS returned_qty
          FROM invoice_line il WHERE il.invoice_id = $1 ORDER BY il.id`, [inv.id]))
        .map((l) => ({ ...l, units: [] as { batch_id: number; box_id: number }[], noLabel: 0 }));
      const left = (l: (typeof lines)[number]) => l.qty - l.returned_qty - l.units.length - l.noLabel;

      for (const code of b.scans) {
        await refuseOldLabel(c, code);
        const batch = await one(c, 'SELECT id, sku_id, barcode FROM batch WHERE barcode = $1', [code]);
        if (!batch) throw new HttpError(400, `Unknown barcode ${code} — count the unit under "no label" instead`);
        const onInvoice = lines.filter((l) => l.sku_id === batch.sku_id);
        if (onInvoice.length === 0) throw new HttpError(400, `${code} is not an item on this invoice`);
        const l = onInvoice.find((x) => left(x) > 0);
        if (!l) throw new HttpError(400, `${onInvoice[0].item_name} (MRP ${onInvoice[0].mrp}): no more units of it can come back on this invoice`);
        // One of the batch's units delivered on this invoice line and not back yet.
        const taken = lines.flatMap((x) => x.units.map((u: { box_id: number }) => u.box_id));
        const unit = await one(c, `SELECT x.id FROM box x WHERE x.batch_id = $1 AND x.status = 'OUT' AND NOT (x.id = ANY($3::int[]))
                                      AND (SELECT ll.order_line_id FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id
                                            WHERE sc.box_id = x.id ORDER BY sc.id DESC LIMIT 1) = $2
                                    ORDER BY x.seq LIMIT 1 FOR UPDATE OF x`, [batch.id, l.order_line_id, taken]);
        if (!unit) throw new HttpError(400, `${code} did not go out on this invoice (or all its units are already back)`);
        l.units.push({ batch_id: batch.id, box_id: unit.id });
      }
      for (const x of b.no_label) {
        const l = lines.find((y) => y.id === x.invoice_line_id);
        if (!l) throw new HttpError(400, 'That item is not on this invoice');
        if (x.qty > left(l)) throw new HttpError(400, `${l.item_name} (MRP ${l.mrp}): only ${left(l)} more unit(s) can come back`);
        l.noLabel += x.qty;
      }

      const today = await todayIst(c);
      const no = await nextNumber(c, 'RET', today);   // numbered in the FY of the return (R24, R25)
      const back = lines.filter((l) => l.units.length + l.noLabel > 0);
      const total = back.reduce((t, l) => t + Math.round((l.units.length + l.noLabel) * Number(l.rate) * 100), 0) / 100;
      const cn = await one(c, `
        INSERT INTO credit_note (invoice_id, store_id, note, recorded_by, status, cn_no, fy, cn_date, total, received_by, received_at)
        VALUES ($1, $2, $3, $4, 'RECEIVED', $5, $6, $7, $8, $4, now()) RETURNING id`,
        [inv.id, inv.store_id, b.note, req.user.id, no, financialYear(today), today, total]);
      for (const l of back) {
        const n = l.units.length + l.noLabel;
        const rl = await one(c, `INSERT INTO return_line (credit_note_id, invoice_line_id, sku_id, qty, received_qty, rate)
                                 VALUES ($1, $2, $3, $4, $4, $5) RETURNING id`, [cn.id, l.id, l.sku_id, n, l.rate]);
        // Returned goods are bad: written off, never back in stock (the return record is their trail).
        for (const u of l.units) {
          await c.query("INSERT INTO return_receipt (return_line_id, batch_id, condition, qty, box_id) VALUES ($1, $2, 'DAMAGED', 1, $3)",
            [rl.id, u.batch_id, u.box_id]);
          await c.query("UPDATE box SET status = 'WRITTEN_OFF' WHERE id = $1", [u.box_id]);
        }
        if (l.noLabel) {
          await c.query("INSERT INTO return_receipt (return_line_id, batch_id, condition, qty) VALUES ($1, NULL, 'DAMAGED', $2)", [rl.id, l.noLabel]);
        }
      }
      await audit(c, req.user.id, 'RETURN', 'credit_note', cn.id, { return_no: no, ...b });
      return { id: cn.id, return_no: no, total };
    });
  });

  app.get('/credit-notes', async (req) => {
    requireCap(req, 'returns.view');
    const q = z.object({
      status: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['RECORDED', 'RECEIVED', 'CANCELLED']).optional()),
      q: z.string().trim().optional(),
      from: z.string().optional(),
      to: z.string().optional(),
    }).parse(req.query);
    return rows(pool, `
      SELECT cn.id, cn.cn_no, cn.cn_date, cn.status, cn.total, cn.recorded_at, cn.received_at, cn.note,
             v.id AS invoice_id, v.invoice_no, v.invoice_date, v.store_name, v.store_area, v.district,
             ru.full_name AS recorded_by, rc.full_name AS received_by,
             (SELECT sum(qty) FROM return_line WHERE credit_note_id = cn.id)::int AS boxes,
             (SELECT sum(received_qty) FROM return_line WHERE credit_note_id = cn.id)::int AS received_boxes
        FROM credit_note cn JOIN store sx ON sx.id = cn.store_id AND sx.active JOIN invoice v ON v.id = cn.invoice_id
        JOIN app_user ru ON ru.id = cn.recorded_by LEFT JOIN app_user rc ON rc.id = cn.received_by
       WHERE ($1::text IS NULL OR cn.status = $1)
         AND ($2::text IS NULL OR cn.cn_no ILIKE '%' || $2 || '%' OR v.invoice_no ILIKE '%' || $2 || '%' OR v.store_name ILIKE '%' || $2 || '%')
         AND ($3::date IS NULL OR cn.cn_date >= $3) AND ($4::date IS NULL OR cn.cn_date <= $4)
       ORDER BY (cn.status = 'RECORDED') DESC, cn.id DESC LIMIT 1000`,
      [q.status ?? null, q.q || null, q.from || null, q.to || null]);
  });

  app.get('/credit-notes/:id', async (req) => {
    requireCap(req, 'returns.view', 'returns.receive');
    const id = Number((req.params as any).id);
    const cn = await one(pool, `
      SELECT cn.*, v.invoice_no, v.invoice_date, v.store_name, v.store_address, v.store_area, v.store_mobile, v.store_gstin,
             v.district, ru.full_name AS recorded_by_name, rc.full_name AS received_by_name
        FROM credit_note cn JOIN store sx ON sx.id = cn.store_id AND sx.active JOIN invoice v ON v.id = cn.invoice_id
        JOIN app_user ru ON ru.id = cn.recorded_by LEFT JOIN app_user rc ON rc.id = cn.received_by
       WHERE cn.id = $1 AND ($2::int IS NULL OR (cn.recorded_by = $2 AND cn.cn_date = (now() AT TIME ZONE 'Asia/Kolkata')::date))`,
      [id, ownToday(req)]);
    if (!cn) throw notFound('Return');
    const lines = await rows(pool, `
      SELECT rl.id, rl.sku_id, rl.qty, rl.received_qty, rl.rate, il.manufacturer, il.item_name, il.packaging, il.pack, il.mrp,
             il.qty AS invoiced_qty,
             coalesce((SELECT json_agg(json_build_object('batch_id', rr.batch_id, 'barcode', b.barcode, 'condition', rr.condition, 'qty', rr.qty)
                                       ORDER BY rr.id)
                         FROM return_receipt rr LEFT JOIN batch b ON b.id = rr.batch_id WHERE rr.return_line_id = rl.id), '[]') AS received
        FROM return_line rl JOIN invoice_line il ON il.id = rl.invoice_line_id
       WHERE rl.credit_note_id = $1 ORDER BY il.manufacturer, il.item_name, il.mrp`, [id]);
    return { ...cn, lines };
  });
}
