import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { notFound, one, pool, rows, tx } from '../db.js';
import { can, requireCap } from '../auth.js';
import { createReceipt } from '../receiving.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date');

const receiptBody = z.object({
  receipt_date: isoDate,
  manufacturer_id: z.number().int(),
  vehicle_no: z.string().trim().min(1, 'vehicle number is required').transform((s) => s.toUpperCase()),
  supplier_invoice_no: z.string().trim().nullable().optional(),
  supplier_invoice_date: isoDate.nullable().optional(),
  lines: z.array(z.object({
    item_id: z.number().int(),
    mrp: z.number().positive().multipleOf(0.01),
    expiry: z.string(),
    qty: z.number().int().positive(),
    cost_per_box: z.number().min(0).multipleOf(0.01).nullable().optional(),
  })).min(1),
});

export async function receiptRoutes(app: FastifyInstance) {
  app.get('/receipts', async (req) => {
    requireCap(req, 'stock.view');
    const q = z.object({ from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
    return rows(pool, `
      SELECT r.id, r.receipt_no, r.receipt_date, r.vehicle_no, r.supplier_invoice_no, r.supplier_invoice_date,
             r.is_opening, m.name AS manufacturer, u.full_name AS received_by, r.created_at,
             count(b.id)::int AS lines, coalesce(sum(b.received_qty), 0)::int AS boxes
        FROM receipt r LEFT JOIN manufacturer m ON m.id = r.manufacturer_id
        JOIN app_user u ON u.id = r.created_by
        LEFT JOIN batch b ON b.receipt_id = r.id
       WHERE ($1::date IS NULL OR r.receipt_date >= $1) AND ($2::date IS NULL OR r.receipt_date <= $2)
       GROUP BY r.id, m.name, u.full_name
       ORDER BY r.id DESC LIMIT 500`, [q.from ?? null, q.to ?? null]);
  });

  app.get('/receipts/:id', async (req) => {
    requireCap(req, 'stock.view');
    const id = Number((req.params as any).id);
    const receipt = await one(pool, `
      SELECT r.*, m.name AS manufacturer, u.full_name AS received_by
        FROM receipt r LEFT JOIN manufacturer m ON m.id = r.manufacturer_id JOIN app_user u ON u.id = r.created_by
       WHERE r.id = $1`, [id]);
    if (!receipt) throw notFound('Receipt');
    const batches = await rows(pool, `
      SELECT b.id, b.barcode, to_char(b.expiry_month, 'MM/YYYY') AS expiry, b.received_qty, b.sellable_qty,
             CASE WHEN $2 THEN b.cost_per_box END AS cost_per_box,
             s.mrp, s.r1 IS NOT NULL AS rated, i.name AS item, i.unit, i.content, mf.name AS manufacturer
        FROM batch b JOIN sku s ON s.id = b.sku_id JOIN item i ON i.id = s.item_id
        JOIN manufacturer mf ON mf.id = i.manufacturer_id
       WHERE b.receipt_id = $1 ORDER BY b.id`, [id, can(req, 'cost.view')]);
    return { ...receipt, batches };
  });

  app.post('/receipts', async (req) => {
    requireCap(req, 'stock.receive');
    const b = receiptBody.parse(req.body);
    // Cost is admin-only (R19): warehouse staff can't set it; admins can fill it in later.
    const lines = b.lines.map((l) => ({ ...l, cost_per_box: can(req, 'cost.view') ? l.cost_per_box : null }));
    return tx((c) => createReceipt(c, req.user.id, { ...b }, lines));
  });
}
