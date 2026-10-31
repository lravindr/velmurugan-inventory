import type pg from 'pg';
import { HttpError, audit, nextNumber, one, todayIst } from './db.js';

export interface ReceiptHeader {
  receipt_date: string;
  manufacturer_id: number | null;
  vehicle_no: string;
  supplier_invoice_no?: string | null;
  supplier_invoice_date?: string | null;
  is_opening?: boolean;
}

export interface ReceiptLine {
  item_id: number;
  mrp: number;
  expiry: string;       // 'YYYY-MM'
  qty: number;          // boxes
  cost_per_box?: number | null;
}

/**
 * Records goods received: one batch with its own barcode per line (R29), a ledger entry
 * per batch, and a new SKU (without rates, so not orderable) for any new MRP (R20).
 * Must run inside the caller's transaction.
 */
export async function createReceipt(c: pg.PoolClient, userId: number, h: ReceiptHeader, lines: ReceiptLine[]) {
  if (lines.length === 0) throw new HttpError(400, 'Add at least one line');
  const today = await todayIst(c);
  if (h.receipt_date > today) throw new HttpError(400, 'Receipt date cannot be in the future');
  const currentMonth = today.slice(0, 7);

  const receiptNo = await nextNumber(c, h.is_opening ? 'OPEN' : 'GRN', h.receipt_date);
  const receipt = await one(c,
    `INSERT INTO receipt (receipt_no, receipt_date, manufacturer_id, vehicle_no, supplier_invoice_no,
                          supplier_invoice_date, is_opening, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, receipt_no`,
    [receiptNo, h.receipt_date, h.manufacturer_id, h.vehicle_no, h.supplier_invoice_no || null,
     h.supplier_invoice_date || null, h.is_opening ?? false, userId]);

  const batches = [];
  for (const [n, l] of lines.entries()) {
    const where = `Line ${n + 1}`;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(l.expiry)) throw new HttpError(400, `${where}: expiry must be a month like 2027-06`);
    // Only good stock is received (R28); expired goods can't be good stock.
    if (l.expiry < currentMonth) throw new HttpError(400, `${where}: expiry ${l.expiry} has already passed`);
    const item = await one(c, 'SELECT id, manufacturer_id, active FROM item WHERE id = $1', [l.item_id]);
    if (!item) throw new HttpError(400, `${where}: item not found`);
    if (h.manufacturer_id !== null && item.manufacturer_id !== h.manufacturer_id) {
      throw new HttpError(400, `${where}: item belongs to a different manufacturer`);
    }
    const sku = await one(c,
      `INSERT INTO sku (item_id, mrp) VALUES ($1, $2)
       ON CONFLICT (item_id, mrp) DO UPDATE SET item_id = EXCLUDED.item_id
       RETURNING id, r1 IS NOT NULL AS rated`, [l.item_id, l.mrp]);
    const batch = await one(c,
      `INSERT INTO batch (sku_id, receipt_id, barcode, expiry_month, cost_per_box, received_qty, sellable_qty)
       VALUES ($1, $2, nextval('barcode_seq')::text, $3, $4, $5, $5) RETURNING id, barcode`,
      [sku.id, receipt.id, `${l.expiry}-01`, l.cost_per_box ?? null, l.qty]);
    await c.query(
      `INSERT INTO stock_ledger (batch_id, bucket, qty_change, reason, ref_type, ref_id, user_id)
       VALUES ($1, 'SELLABLE', $2, $3, 'receipt', $4, $5)`,
      [batch.id, l.qty, h.is_opening ? 'OPENING' : 'RECEIPT', receipt.id, userId]);
    batches.push({ ...batch, sku_id: sku.id, needs_rates: !sku.rated });
  }
  await audit(c, userId, h.is_opening ? 'OPENING_STOCK' : 'RECEIVE', 'receipt', receipt.id, { header: h, lines });
  return { id: receipt.id, receipt_no: receipt.receipt_no, batches };
}
