import type { FastifyInstance, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { z } from 'zod';
import { HttpError, audit, financialYear, nextNumber, notFound, one, pool, rows, todayIst, tx } from '../db.js';
import { requireCap } from '../auth.js';
import { moveStock } from './stock.js';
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

/** A Receiving Agent sees and handles only the returns they recorded; the Super Admin sees all. */
export const ownReturns = (req: FastifyRequest) => (req.user.role === 'RECEIVING_AGENT' ? req.user.id : null);

async function lockRecorded(c: pg.PoolClient, id: number, ownerId: number | null = null) {
  const cn = await one(c, 'SELECT * FROM credit_note WHERE id = $1 AND ($2::int IS NULL OR recorded_by = $2) FOR UPDATE', [id, ownerId]);
  if (!cn) throw notFound('Return');
  if (cn.status !== 'RECORDED') throw new HttpError(409, `This return is already ${cn.status.toLowerCase()}`);
  return cn;
}

export async function returnRoutes(app: FastifyInstance) {
  // Sales Admin records which boxes are coming back (R16, R26: any invoice, any age).
  app.post('/credit-notes', async (req) => {
    requireCap(req, 'returns.record');
    const b = z.object({
      invoice_id: z.number().int(),
      note: z.string().trim().default(''),
      lines: z.array(z.object({ invoice_line_id: z.number().int(), qty: z.number().int().positive() })).min(1, 'Add at least one item'),
    }).parse(req.body);
    return tx(async (c) => {
      // Locking the invoice serialises returns against it, so two can't over-return the same line.
      const inv = await one(c, 'SELECT id, store_id FROM invoice WHERE id = $1 FOR UPDATE', [b.invoice_id]);
      if (!inv) throw notFound('Invoice');
      const lines = new Map((await rows(c, `
        SELECT il.id, il.sku_id, il.item_name, il.mrp, il.qty, il.rate, ${RETURNED_SQL} AS returned_qty
          FROM invoice_line il WHERE il.invoice_id = $1`, [inv.id])).map((l) => [l.id, l]));
      const cn = await one(c, 'INSERT INTO credit_note (invoice_id, store_id, note, recorded_by) VALUES ($1, $2, $3, $4) RETURNING id',
        [inv.id, inv.store_id, b.note, req.user.id]);
      for (const x of b.lines) {
        const l = lines.get(x.invoice_line_id);
        if (!l) throw new HttpError(400, 'That item is not on this invoice');
        const left = l.qty - l.returned_qty;
        if (x.qty > left) throw new HttpError(400, `${l.item_name} (MRP ${l.mrp}): only ${left} unit(s) can still be returned`);
        await c.query('INSERT INTO return_line (credit_note_id, invoice_line_id, sku_id, qty, rate) VALUES ($1, $2, $3, $4, $5)',
          [cn.id, l.id, l.sku_id, x.qty, l.rate]);
      }
      await audit(c, req.user.id, 'RECORD_RETURN', 'credit_note', cn.id, b);
      return cn;
    });
  });

  app.get('/credit-notes', async (req) => {
    requireCap(req, 'returns.receive');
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
         AND ($5::int IS NULL OR cn.recorded_by = $5)
         AND ($2::text IS NULL OR cn.cn_no ILIKE '%' || $2 || '%' OR v.invoice_no ILIKE '%' || $2 || '%' OR v.store_name ILIKE '%' || $2 || '%')
         AND ($3::date IS NULL OR cn.cn_date >= $3) AND ($4::date IS NULL OR cn.cn_date <= $4)
       ORDER BY (cn.status = 'RECORDED') DESC, cn.id DESC LIMIT 1000`,
      [q.status ?? null, q.q || null, q.from || null, q.to || null, ownReturns(req)]);
  });

  app.get('/credit-notes/:id', async (req) => {
    requireCap(req, 'returns.receive');
    const id = Number((req.params as any).id);
    const cn = await one(pool, `
      SELECT cn.*, v.invoice_no, v.invoice_date, v.store_name, v.store_address, v.store_area, v.store_mobile, v.store_gstin,
             v.district, ru.full_name AS recorded_by_name, rc.full_name AS received_by_name
        FROM credit_note cn JOIN store sx ON sx.id = cn.store_id AND sx.active JOIN invoice v ON v.id = cn.invoice_id
        JOIN app_user ru ON ru.id = cn.recorded_by LEFT JOIN app_user rc ON rc.id = cn.received_by
       WHERE cn.id = $1 AND ($2::int IS NULL OR cn.recorded_by = $2)`, [id, ownReturns(req)]);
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

  /**
   * Warehouse receives the boxes (R16, R37). Each entry is a scanned barcode (or none if the
   * label is missing) with a condition and a box count. Good boxes go back into their batch;
   * damaged/expired, expired-batch and unknown-barcode boxes are written off by the receiver
   * there and then (no admin review). The credit note covers every box received, good or not.
   */
  app.post('/credit-notes/:id/receive', async (req) => {
    requireCap(req, 'returns.receive');
    const id = Number((req.params as any).id);
    const b = z.object({
      entries: z.array(z.object({
        return_line_id: z.number().int(),
        barcode: z.string().trim().optional(),
        condition: z.enum(['GOOD', 'DAMAGED']),
        qty: z.number().int().positive(),
      })).min(1, 'Scan at least one unit'),
    }).parse(req.body);
    return tx(async (c) => {
      const cn = await lockRecorded(c, id, ownReturns(req));
      const lines = new Map((await rows(c, `SELECT rl.*, il.item_name, il.mrp FROM return_line rl JOIN invoice_line il ON il.id = rl.invoice_line_id
                                              WHERE rl.credit_note_id = $1`, [id])).map((l) => [l.id, { ...l, got: 0 }]));
      const expiredWrittenOff: string[] = [];
      for (const e of b.entries) {
        const l = lines.get(e.return_line_id);
        if (!l) throw new HttpError(400, 'That item is not on this return');
        l.got += e.qty;
        if (l.got > l.qty) throw new HttpError(400, `${l.item_name} (MRP ${l.mrp}): only ${l.qty} unit(s) were recorded as coming back`);
        let batch: any = null;
        let boxId: number | null = null;
        if (e.barcode) {
          // A returned unit is scanned by its batch barcode (R29a): one entry, one unit of a batch that went out on this invoice.
          if (e.qty !== 1) throw new HttpError(400, 'Scan each returned unit on its own');
          await refuseOldLabel(c, e.barcode);
          const found = await one(c, `SELECT b.id AS batch_id, b.sku_id, b.barcode, batch_is_expired(b.expiry_month) AS expired
                                        FROM batch b WHERE b.barcode = $1`, [e.barcode]);
          if (!found) throw new HttpError(400, `Unknown barcode ${e.barcode} — receive it as "no barcode" instead`);
          if (found.sku_id !== l.sku_id) throw new HttpError(400, `${found.barcode} is a different item or MRP from ${l.item_name} (MRP ${l.mrp})`);
          const invLine = await one(c, 'SELECT order_line_id FROM invoice_line WHERE id = $1', [l.invoice_line_id]);
          // One of the batch's units delivered on this invoice and not back yet.
          const box = await one(c, `SELECT x.id, x.code, $3::text AS barcode, x.batch_id, $4::int AS sku_id, $5::boolean AS expired
                                      FROM box x WHERE x.batch_id = $1 AND x.status = 'OUT'
                                       AND (SELECT ll.order_line_id FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id
                                             WHERE sc.box_id = x.id ORDER BY sc.id DESC LIMIT 1) = $2
                                     ORDER BY x.seq LIMIT 1 FOR UPDATE OF x`,
            [found.batch_id, invLine.order_line_id, found.barcode, found.sku_id, found.expired]);
          if (!box) throw new HttpError(409, `No unit of ${found.barcode} went out on this invoice that isn't already back`);
          batch = { id: box.batch_id, sku_id: box.sku_id, barcode: box.barcode, expired: box.expired };
          boxId = box.id;
        }
        // An expired batch can't go back to sellable stock (design 5.6): those boxes are written off.
        let condition = e.condition;
        if (condition === 'GOOD' && batch?.expired) { condition = 'DAMAGED'; expiredWrittenOff.push(batch.barcode); }
        if (condition === 'GOOD' && !batch) throw new HttpError(400, 'Units without a barcode can\'t go back to stock; mark them Damaged/Expired');
        await c.query('INSERT INTO return_receipt (return_line_id, batch_id, condition, qty, box_id) VALUES ($1, $2, $3, $4, $5)',
          [l.id, batch?.id ?? null, condition, e.qty, boxId]);
        if (boxId) await c.query('UPDATE box SET status = $2 WHERE id = $1', [boxId, condition === 'GOOD' ? 'IN_STOCK' : 'WRITTEN_OFF']);
        // Damaged boxes never re-enter stock; the return receipt is their record.
        if (condition === 'GOOD') {
          await moveStock(c, { batchId: batch.id, bucket: 'SELLABLE', qty: e.qty, reason: 'RETURN_GOOD', refType: 'credit_note', refId: id, userId: req.user.id });
        }
      }
      let total = 0;
      for (const l of lines.values()) {
        await c.query('UPDATE return_line SET received_qty = $2 WHERE id = $1', [l.id, l.got]);
        total += Math.round(l.got * l.rate * 100);
      }
      const today = await todayIst(c);
      const cnNo = await nextNumber(c, 'CN', today);   // numbered in the FY it's received (R24, R25)
      await c.query(`UPDATE credit_note SET status = 'RECEIVED', cn_no = $2, fy = $3, cn_date = $4, total = $5,
                            received_by = $6, received_at = now() WHERE id = $1`,
        [id, cnNo, financialYear(today), today, total / 100, req.user.id]);
      await audit(c, req.user.id, 'RECEIVE_RETURN', 'credit_note', id, { cn_no: cnNo, entries: b.entries, expired_written_off: expiredWrittenOff });
      return { id: cn.id, cn_no: cnNo, total: total / 100, expired_written_off: expiredWrittenOff };
    });
  });

  // A recorded return that never arrives can be cancelled; nothing has moved yet.
  app.post('/credit-notes/:id/cancel', async (req) => {
    requireCap(req, 'returns.record');
    const id = Number((req.params as any).id);
    return tx(async (c) => {
      await lockRecorded(c, id, ownReturns(req));
      await c.query("UPDATE credit_note SET status = 'CANCELLED', cancelled_by = $2, cancelled_at = now() WHERE id = $1", [id, req.user.id]);
      await audit(c, req.user.id, 'CANCEL_RETURN', 'credit_note', id);
      return { ok: true };
    });
  });
}
