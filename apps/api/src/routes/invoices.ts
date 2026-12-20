import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { notFound, one, pool, rows } from '../db.js';
import { requireCap } from '../auth.js';
import { returnedByLine } from './returns.js';

/** Invoices are created only by closing a load and are never edited (R36). */
export async function invoiceRoutes(app: FastifyInstance) {
  app.get('/invoices', async (req) => {
    // The Receiving Agent has no Invoices screen but looks invoices up to record a return (R16).
    requireCap(req, 'invoices.view', 'returns.record');
    const q = z.object({
      q: z.string().trim().optional(),
      from: z.string().optional(),
      to: z.string().optional(),
      load_id: z.coerce.number().int().optional(),
    }).parse(req.query);
    return rows(pool, `
      SELECT v.id, v.invoice_no, v.invoice_date, v.store_name, v.store_area, v.district, v.vehicle_no, v.driver_name,
             v.total, ld.load_no, (SELECT sum(qty) FROM invoice_line WHERE invoice_id = v.id)::int AS boxes
        FROM invoice v JOIN store sx ON sx.id = v.store_id AND sx.active JOIN load ld ON ld.id = v.load_id
       WHERE ($5::int IS NULL OR ld.created_by = $5) AND ($1::text IS NULL OR v.invoice_no ILIKE '%' || $1 || '%' OR v.store_name ILIKE '%' || $1 || '%')
         AND ($2::date IS NULL OR v.invoice_date >= $2) AND ($3::date IS NULL OR v.invoice_date <= $3)
         AND ($4::int IS NULL OR v.load_id = $4)
       ORDER BY v.id DESC LIMIT 1000`, [q.q || null, q.from || null, q.to || null, q.load_id ?? null,
        req.user.role === 'DELIVERY_AGENT' ? req.user.id : null]);   // a Delivery Agent sees only their trucks' invoices
  });

  app.get('/invoices/:id', async (req) => {
    // The Receiving Agent has no Invoices screen but looks invoices up to record a return (R16).
    requireCap(req, 'invoices.view', 'returns.record');
    const id = Number((req.params as any).id);
    const inv = await one(pool, `SELECT v.*, ld.load_no FROM invoice v JOIN store sx ON sx.id = v.store_id AND sx.active JOIN load ld ON ld.id = v.load_id
                                WHERE v.id = $1 AND ($2::int IS NULL OR ld.created_by = $2)`, [id, req.user.role === 'DELIVERY_AGENT' ? req.user.id : null]);
    if (!inv) throw notFound('Invoice');
    const lines = await rows(pool, `
      SELECT il.id, il.sku_id, il.manufacturer, il.item_name, il.packaging, il.pack, il.mrp, il.qty, il.rate, il.amount, o.order_no,
             (SELECT string_agg(b.barcode, ', ' ORDER BY b.barcode) FROM invoice_line_batch x JOIN batch b ON b.id = x.batch_id
               WHERE x.invoice_line_id = il.id) AS barcodes
        FROM invoice_line il JOIN order_line l ON l.id = il.order_line_id JOIN sales_order o ON o.id = l.order_id
       WHERE il.invoice_id = $1 ORDER BY il.manufacturer, il.item_name, il.mrp`, [id]);
    const orders = await rows(pool, `SELECT o.order_no, u.full_name AS rep FROM invoice_order io JOIN sales_order o ON o.id = io.order_id
                                      JOIN app_user u ON u.id = o.rep_id WHERE io.invoice_id = $1 ORDER BY o.id`, [id]);
    // Every return against this invoice, whichever FY it falls in (R25).
    const returned = new Map((await returnedByLine(pool, id)).map((r) => [r.id, r.returned_qty]));
    const creditNotes = await rows(pool, `SELECT id, cn_no, cn_date, status, total, recorded_at FROM credit_note
                                           WHERE invoice_id = $1 AND status <> 'CANCELLED' ORDER BY id`, [id]);
    return { ...inv, lines: lines.map((l) => ({ ...l, returned_qty: returned.get(l.id) ?? 0 })), orders, credit_notes: creditNotes };
  });
}
