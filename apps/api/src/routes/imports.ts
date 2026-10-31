import type pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { parse } from 'csv-parse/sync';
import { HttpError, audit, one, todayIst, tx } from '../db.js';
import { requireCap } from '../auth.js';
import { createReceipt, type ReceiptLine } from '../receiving.js';
import { rateOrderError } from './items.js';

/** Column templates shown in the UI; the first row of an import must contain these headers. */
export const TEMPLATES = {
  stores: ['district', 'area', 'name', 'address', 'place', 'pin', 'mobile', 'gstin', 'rate_tier', 'distance'],
  items: ['manufacturer', 'item', 'unit', 'content', 'group', 'min_stock', 'mrp', 'r1', 'r2', 'r3'],
  'opening-stock': ['manufacturer', 'item', 'mrp', 'expiry', 'qty', 'cost_per_box'],
} as const;

type Kind = keyof typeof TEMPLATES;
type Row = Record<string, string>;

class RowErrors {
  list: string[] = [];
  add(row: number, msg: string) { this.list.push(`Row ${row}: ${msg}`); }
}

const up = (s: string) => s.trim().toUpperCase();
/**
 * Blank -> null. Plain or Indian-grouped numbers ("2533", "1,23,456.50", "₹ 2,533") -> number,
 * at most 2 decimals. Anything else ("12a", "1e3", "-5") -> NaN, which every caller rejects.
 */
const optNum = (s: string) => {
  const t = s.replace(/[,\s₹]/g, '');
  if (t === '') return null;
  return /^\d+(\.\d{1,2})?$/.test(t) ? Number(t) : NaN;
};

/** Accepts 2027-06, 06/2027, 06-2027, 06/27. Returns 'YYYY-MM' or null. */
function parseExpiry(s: string): string | null {
  const t = s.trim();
  let year: string, month: string;
  let m = t.match(/^(\d{4})-(\d{1,2})$/);
  if (m) [year, month] = [m[1], m[2]];
  else if ((m = t.match(/^(\d{1,2})[/-](\d{2}|\d{4})$/))) [year, month] = [m[2].length === 2 ? '20' + m[2] : m[2], m[1]];
  else return null;
  const mm = Number(month);
  return mm >= 1 && mm <= 12 ? `${year}-${String(mm).padStart(2, '0')}` : null;
}

async function findOrCreate(c: pg.PoolClient, table: 'district' | 'manufacturer', name: string): Promise<number> {
  const r = await one(c, `INSERT INTO ${table} (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [name]);
  return r.id;
}

async function importStores(c: pg.PoolClient, data: Row[], errors: RowErrors) {
  let created = 0, skipped = 0;
  for (const [n, r] of data.entries()) {
    const row = n + 2;
    const tier = Number(r.rate_tier || '1');
    const distance = up(r.distance || 'NEAR');
    if (!r.district?.trim() || !r.area?.trim() || !r.name?.trim()) { errors.add(row, 'district, area and name are required'); continue; }
    if (![1, 2, 3].includes(tier)) { errors.add(row, 'rate_tier must be 1, 2 or 3'); continue; }
    if (!['NEAR', 'FAR'].includes(distance)) { errors.add(row, 'distance must be NEAR or FAR'); continue; }
    if (r.pin?.trim() && !/^\d{6}$/.test(r.pin.trim())) { errors.add(row, 'pin must be 6 digits'); continue; }
    const districtId = await findOrCreate(c, 'district', up(r.district));
    const area = await one(c,
      `INSERT INTO area (district_id, name) VALUES ($1, $2)
       ON CONFLICT (district_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id`, [districtId, up(r.area)]);
    const exists = await one(c, 'SELECT id FROM store WHERE area_id = $1 AND name = $2', [area.id, up(r.name)]);
    if (exists) { skipped++; continue; }
    await c.query(
      `INSERT INTO store (name, address, place, pin, district_id, area_id, mobile, gstin, rate_tier, distance)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [up(r.name), (r.address ?? '').trim(), up(r.place ?? ''), (r.pin ?? '').trim(), districtId, area.id,
       (r.mobile ?? '').trim(), up(r.gstin ?? ''), tier, distance]);
    created++;
  }
  return { created, skipped_existing: skipped };
}

async function importItems(c: pg.PoolClient, data: Row[], errors: RowErrors, userId: number) {
  let items = 0, skus = 0, rated = 0;
  for (const [n, r] of data.entries()) {
    const row = n + 2;
    if (!r.manufacturer?.trim() || !r.item?.trim()) { errors.add(row, 'manufacturer and item are required'); continue; }
    const mrp = optNum(r.mrp ?? '');
    const rates = [optNum(r.r1 ?? ''), optNum(r.r2 ?? ''), optNum(r.r3 ?? '')];
    const minStock = optNum(r.min_stock ?? '');
    if (mrp !== null && !(mrp > 0)) { errors.add(row, 'mrp must be a positive number'); continue; }
    if (rates.some((x) => x !== null && !(x > 0))) { errors.add(row, 'rates must be positive numbers'); continue; }
    if (rates.some((x) => x === null) && rates.some((x) => x !== null)) { errors.add(row, 'give all of r1, r2, r3 or none'); continue; }
    if (rates[0] !== null && mrp === null) { errors.add(row, 'rates need an mrp'); continue; }
    const orderError = rates[0] !== null ? rateOrderError(rates[0], rates[1]!, rates[2]!) : null;
    if (orderError) { errors.add(row, orderError); continue; }
    if (minStock !== null && !(Number.isInteger(minStock) && minStock >= 0)) { errors.add(row, 'min_stock must be a whole number'); continue; }
    const mId = await findOrCreate(c, 'manufacturer', up(r.manufacturer));
    const item = await one(c,
      `INSERT INTO item (manufacturer_id, name, unit, content, item_group, min_stock) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (manufacturer_id, name) DO UPDATE
         SET unit = EXCLUDED.unit, content = EXCLUDED.content, item_group = EXCLUDED.item_group, min_stock = EXCLUDED.min_stock
       RETURNING id, (xmax = 0) AS inserted`,
      [mId, r.item.trim(), up(r.unit || 'BOX'), up(r.content ?? ''), (r.group ?? '').trim(), minStock]);
    if (item.inserted) items++;
    if (mrp === null) continue;
    const sku = await one(c,
      `INSERT INTO sku (item_id, mrp) VALUES ($1, $2)
       ON CONFLICT (item_id, mrp) DO UPDATE SET item_id = EXCLUDED.item_id RETURNING id, (xmax = 0) AS inserted`,
      [item.id, mrp]);
    if (sku.inserted) skus++;
    if (rates[0] !== null) {
      await c.query('UPDATE sku SET r1 = $2, r2 = $3, r3 = $4, rates_set_at = now(), rates_set_by = $5 WHERE id = $1',
        [sku.id, ...rates, userId]);
      rated++;
    }
  }
  return { new_items: items, new_mrps: skus, rates_set: rated };
}

async function importOpeningStock(c: pg.PoolClient, data: Row[], errors: RowErrors, userId: number) {
  const lines: ReceiptLine[] = [];
  for (const [n, r] of data.entries()) {
    const row = n + 2;
    const item = await one(c,
      `SELECT i.id FROM item i JOIN manufacturer m ON m.id = i.manufacturer_id
        WHERE m.name = $1 AND lower(i.name) = lower($2)`, [up(r.manufacturer ?? ''), (r.item ?? '').trim()]);
    if (!item) { errors.add(row, `item "${r.item}" of "${r.manufacturer}" not found — import items first`); continue; }
    const mrp = optNum(r.mrp ?? '');
    const qty = optNum(r.qty ?? '');
    const cost = optNum(r.cost_per_box ?? '');
    const expiry = parseExpiry(r.expiry ?? '');
    if (!(mrp && mrp > 0)) { errors.add(row, 'mrp must be a positive number'); continue; }
    if (!(qty && Number.isInteger(qty) && qty > 0)) { errors.add(row, 'qty must be a whole number above 0'); continue; }
    if (!expiry) { errors.add(row, 'expiry must look like 06/2027 or 2027-06'); continue; }
    if (cost !== null && !(cost >= 0)) { errors.add(row, 'cost_per_box must be a number'); continue; }
    lines.push({ item_id: item.id, mrp, expiry, qty, cost_per_box: cost });
  }
  if (errors.list.length) return {};
  const today = await todayIst(c);
  const receipt = await createReceipt(c, userId, { receipt_date: today, manufacturer_id: null, vehicle_no: 'OPENING', is_opening: true }, lines);
  return { receipt_id: receipt.id, receipt_no: receipt.receipt_no, batches: receipt.batches.length,
           boxes: lines.reduce((s, l) => s + l.qty, 0) };
}

export async function importRoutes(app: FastifyInstance) {
  app.get('/import/templates', async () => TEMPLATES);

  // All-or-nothing: any row error rolls back the whole file and lists every problem.
  app.post('/import/:kind', async (req) => {
    requireCap(req, 'import');
    const kind = (req.params as any).kind as Kind;
    if (!(kind in TEMPLATES)) throw new HttpError(404, 'Unknown import type');
    if (typeof req.body !== 'string' || !req.body.trim()) throw new HttpError(400, 'Upload a CSV file');
    let data: Row[];
    try {
      data = parse(req.body, {
        columns: (h: string[]) => h.map((x) => x.trim().toLowerCase().replace(/\s+/g, '_')),
        skip_empty_lines: true, trim: true, bom: true,
      });
    } catch (e: any) {
      throw new HttpError(400, `Could not read the CSV: ${e.message}`);
    }
    if (data.length === 0) throw new HttpError(400, 'The file has no data rows');
    const missing = TEMPLATES[kind].filter((col) => !(col in data[0]));
    if (missing.length) throw new HttpError(400, `Missing columns: ${missing.join(', ')}`);

    const errors = new RowErrors();
    const result = await tx(async (c) => {
      const summary = kind === 'stores' ? await importStores(c, data, errors)
        : kind === 'items' ? await importItems(c, data, errors, req.user.id)
        : await importOpeningStock(c, data, errors, req.user.id);
      if (errors.list.length) throw new HttpError(400, `${errors.list.length} row(s) have problems; nothing was imported`, errors.list);
      await audit(c, req.user.id, 'IMPORT', kind, null, { rows: data.length, ...summary });
      return summary;
    });
    return { rows: data.length, ...result };
  });
}
