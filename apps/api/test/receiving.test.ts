import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { currentFy, month, startTestApp, today, type TestApp } from './helpers.js';
import { financialYear } from '../src/db.js';

let t: TestApp;
before(async () => { t = await startTestApp(); });
after(async () => { await t.close(); });

describe('financial year', () => {
  it('runs April to March', () => {
    assert.equal(financialYear('2026-03-31'), '2025-26');
    assert.equal(financialYear('2026-04-01'), '2026-27');
    assert.equal(financialYear('2026-10-31'), '2026-27');
    assert.equal(financialYear('2099-12-31'), '2099-00');
  });
});

describe('receiving stock', () => {
  let mfr: number, item: number;
  before(async () => ({ manufacturerId: mfr, itemId: item } = await t.makeItem()));

  it('numbers receipts VA/GRN/<FY>/00001, then 00002', async () => {
    const a = await t.receive(t.adminToken, mfr, [{ item_id: item, mrp: 150, expiry: month(6), qty: 1 }]);
    const b = await t.receive(t.adminToken, mfr, [{ item_id: item, mrp: 150, expiry: month(6), qty: 1 }]);
    assert.equal(a.body.receipt_no, `VA/GRN/${currentFy()}/00001`);
    assert.equal(b.body.receipt_no, `VA/GRN/${currentFy()}/00002`);
  });

  it('gives a failed receipt’s number back, so the series has no gaps', async () => {
    const bad = await t.receive(t.adminToken, mfr, [
      { item_id: item, mrp: 150, expiry: month(6), qty: 1 },
      { item_id: item, mrp: 150, expiry: '2020-01', qty: 1 },
    ]);
    assert.equal(bad.status, 400);
    const good = await t.receive(t.adminToken, mfr, [{ item_id: item, mrp: 150, expiry: month(6), qty: 1 }]);
    assert.equal(good.body.receipt_no, `VA/GRN/${currentFy()}/00003`);
  });

  it('creates one batch with its own barcode per line, and a ledger entry each', async () => {
    const r = await t.receive(t.adminToken, mfr, [
      { item_id: item, mrp: 150, expiry: month(6), qty: 24 },
      { item_id: item, mrp: 150, expiry: month(9), qty: 10 },
    ]);
    assert.equal(r.status, 200);
    const [b1, b2] = r.body.batches;
    assert.equal(Number(b2.barcode), Number(b1.barcode) + 1);
    assert.equal(b1.sku_id, b2.sku_id, 'same item + MRP = same SKU');
    const ledger = await t.sql("SELECT batch_id, qty_change, reason, bucket FROM stock_ledger WHERE ref_type = 'receipt' AND ref_id = $1 ORDER BY batch_id", [r.body.id]);
    assert.deepEqual(ledger, [
      { batch_id: b1.id, qty_change: 24, reason: 'RECEIPT', bucket: 'SELLABLE' },
      { batch_id: b2.id, qty_change: 10, reason: 'RECEIPT', bucket: 'SELLABLE' },
    ]);
    const [b] = await t.sql('SELECT expiry_month::text, received_qty, sellable_qty FROM batch WHERE id = $1', [b1.id]);
    assert.deepEqual(b, { expiry_month: `${month(6)}-01`, received_qty: 24, sellable_qty: 24 });
  });

  it('creates a new, unrated SKU for a new MRP and reuses existing ones', async () => {
    const before = (await t.sql('SELECT count(*)::int AS n FROM sku WHERE item_id = $1', [item]))[0].n;
    const r = await t.receive(t.adminToken, mfr, [
      { item_id: item, mrp: 150, expiry: month(6), qty: 1 },
      { item_id: item, mrp: 175.5, expiry: month(6), qty: 1 },
    ]);
    assert.equal((await t.sql('SELECT count(*)::int AS n FROM sku WHERE item_id = $1', [item]))[0].n, before + 1);
    assert.equal(r.body.batches[1].needs_rates, true);
  });

  it('accepts stock expiring this month but refuses goods that have already expired', async () => {
    assert.equal((await t.receive(t.adminToken, mfr, [{ item_id: item, mrp: 150, expiry: month(0), qty: 1 }])).status, 200);
    const r = await t.receive(t.adminToken, mfr, [{ item_id: item, mrp: 150, expiry: month(-1), qty: 1 }]);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /already passed/);
  });

  it('refuses future dates, bad expiry formats, zero quantities and missing vehicle numbers', async () => {
    const line = { item_id: item, mrp: 150, expiry: month(6), qty: 1 };
    const tomorrow = new Date(Date.now() + 5.5 * 3600_000 + 86400_000).toISOString().slice(0, 10);
    const post = (body: object) => t.post('/receipts', t.adminToken, { receipt_date: today(), supplier_invoice_no: 'SUP-1', supplier_invoice_date: today(), manufacturer_id: mfr, vehicle_no: 'TN01', lines: [line], ...body });
    assert.equal((await post({ receipt_date: tomorrow })).status, 400);
    assert.equal((await post({ lines: [{ ...line, expiry: '06/2027' }] })).status, 400);
    assert.equal((await post({ lines: [{ ...line, expiry: '2027-13' }] })).status, 400);
    assert.equal((await post({ lines: [{ ...line, qty: 0 }] })).status, 400);
    assert.equal((await post({ lines: [{ ...line, qty: 1.5 }] })).status, 400);
    assert.equal((await post({ lines: [] })).status, 400);
    assert.equal((await post({ vehicle_no: '' })).status, 400);
    // The supplier invoice number and date are mandatory.
    for (const missing of [{ supplier_invoice_no: '' }, { supplier_invoice_no: undefined }, { supplier_invoice_date: undefined }, { supplier_invoice_date: null }]) {
      const r = await post(missing);
      assert.equal(r.status, 400, JSON.stringify(missing));
      assert.match(r.body.error, /supplier invoice/);
    }
  });

  it('refuses an item from a different manufacturer', async () => {
    const other = await t.makeItem();
    const r = await t.receive(t.adminToken, mfr, [{ item_id: other.itemId, mrp: 150, expiry: month(6), qty: 1 }]);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /different manufacturer/);
  });

  it('stores vehicle in capitals and optional supplier invoice details', async () => {
    const r = await t.post('/receipts', t.adminToken, {
      receipt_date: today(), manufacturer_id: mfr, vehicle_no: 'tn07w5177', supplier_invoice_no: 'INV-88', supplier_invoice_date: today(),
      lines: [{ item_id: item, mrp: 150, expiry: month(6), qty: 3 }],
    });
    const d = await t.get(`/receipts/${r.body.id}`, t.adminToken);
    assert.equal(d.body.vehicle_no, 'TN07W5177');
    assert.equal(d.body.supplier_invoice_no, 'INV-88');
    assert.ok(!('cost_per_box' in d.body.batches[0]), 'no cost (R19)');
    assert.equal(d.body.batches[0].expiry, month(6).split('-').reverse().join('/'));
  });

  it('lists receipts newest first with line and box counts', async () => {
    const list = await t.get('/receipts', t.adminToken);
    assert.ok(list.body.length >= 5);
    assert.ok(list.body[0].id > list.body[1].id);
    assert.equal(list.body[0].boxes, 3);
  });
});

describe('barcode lookup', () => {
  it('finds a batch by its label barcode', async () => {
    const f = await t.stockedItem(7);
    const r = await t.get(`/batches/lookup?barcode=${f.barcode}`, t.adminToken);
    assert.equal(r.status, 200);
    assert.equal(r.body.id, f.batchId);
    assert.equal(r.body.sellable_qty, 7);
    assert.equal(r.body.expired, false);
  });

  it('returns 404 for an unknown barcode', async () => {
    assert.equal((await t.get('/batches/lookup?barcode=99999999', t.adminToken)).status, 404);
  });
});
