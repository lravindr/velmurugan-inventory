import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { month, startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
before(async () => { t = await startTestApp(); });
after(async () => { await t.close(); });

const stockRow = async (skuId: number) => (await t.get('/stock', t.adminToken)).body.find((s: any) => s.sku_id === skuId);
const batch = async (id: number) => (await t.sql('SELECT sellable_qty, inspection_qty FROM batch WHERE id = $1', [id]))[0];
const expire = (batchId: number) => t.sql('UPDATE batch SET expiry_month = $2::date WHERE id = $1', [batchId, `${month(-1)}-01`]);

/** Puts `qty` boxes of a batch into pending inspection, the way a damaged return will (Milestone 3). */
async function toInspection(batchId: number | null, skuId: number, qty: number) {
  if (batchId) {
    await t.sql('UPDATE batch SET inspection_qty = inspection_qty + $2 WHERE id = $1', [batchId, qty]);
    await t.sql("INSERT INTO stock_ledger (batch_id, bucket, qty_change, reason, user_id) VALUES ($1, 'INSPECTION', $2, 'RETURN_INSPECTION', 1)", [batchId, qty]);
  }
  const [x] = await t.sql("INSERT INTO inspection_item (sku_id, batch_id, qty, source) VALUES ($1, $2, $3, $4) RETURNING id",
    [skuId, batchId, qty, batchId ? 'RETURN' : 'RETURN_UNKNOWN_BARCODE']);
  return x.id as number;
}

describe('stock figures', () => {
  it('physical and available add up across batches of the same item + MRP', async () => {
    const f = await t.stockedItem(20);
    await t.receive(t.adminToken, f.manufacturerId, [{ item_id: f.itemId, mrp: 150, expiry: month(3), qty: 5 }]);
    const s = await stockRow(f.skuId);
    assert.equal(s.physical_qty, 25);
    assert.equal(s.reserved_qty, 0);
    assert.equal(s.available_qty, 25);
    const detail = await t.get(`/stock/skus/${f.skuId}`, t.adminToken);
    assert.equal(detail.body.batches.length, 2);
    assert.ok(detail.body.batches[0].expiry_month <= detail.body.batches[1].expiry_month, 'earliest expiry first');
  });

  it('expired batches are not sellable: excluded from physical and shown separately', async () => {
    const f = await t.stockedItem(12);
    await t.receive(t.adminToken, f.manufacturerId, [{ item_id: f.itemId, mrp: 150, expiry: month(6), qty: 8 }]);
    await expire(f.batchId);
    const s = await stockRow(f.skuId);
    assert.equal(s.physical_qty, 8);
    assert.equal(s.expired_qty, 12);
    assert.equal(s.available_qty, 8);
    assert.equal((await t.get(`/batches/lookup?barcode=${f.barcode}`, t.adminToken)).body.expired, true);
  });

  it('a batch stays sellable until the last day of its expiry month', async () => {
    const f = await t.stockedItem(4);
    await t.sql('UPDATE batch SET expiry_month = $2::date WHERE id = $1', [f.batchId, `${month(0)}-01`]);
    assert.equal((await stockRow(f.skuId)).physical_qty, 4);
  });

  it('flags low stock against the item minimum', async () => {
    const { manufacturerId, itemId } = await t.makeItem({ minStock: 10 });
    const r = await t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 60, expiry: month(6), qty: 9 }]);
    const skuId = r.body.batches[0].sku_id;
    assert.equal((await stockRow(skuId)).low_stock, true);
    await t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 60, expiry: month(6), qty: 1 }]);
    assert.equal((await stockRow(skuId)).low_stock, false, 'exactly at the minimum is not low');
  });

  it('can filter to items that have stock', async () => {
    const { itemId } = await t.makeItem();
    const sku = (await t.post('/skus', t.adminToken, { item_id: itemId, mrp: 99 })).body.id;
    assert.ok((await t.get('/stock', t.adminToken)).body.some((s: any) => s.sku_id === sku));
    assert.ok(!(await t.get('/stock?in_stock=true', t.adminToken)).body.some((s: any) => s.sku_id === sku));
  });
});

describe('adjustments', () => {
  it('reduces stock with a reason and writes a ledger entry', async () => {
    const f = await t.stockedItem(20);
    const r = await t.post('/adjustments', t.adminToken, { batch_id: f.batchId, qty_change: -3, reason: 'DAMAGED', note: 'crushed' });
    assert.equal(r.status, 200);
    assert.equal((await batch(f.batchId)).sellable_qty, 17);
    const ledger = await t.get(`/batches/${f.batchId}/ledger`, t.adminToken);
    const last = ledger.body.entries.at(-1);
    assert.equal(last.reason, 'ADJUSTMENT');
    assert.equal(last.qty_change, -3);
    assert.equal(last.note, 'DAMAGED: crushed');
    assert.equal(last.sellable_after, 17);
  });

  it('allows count corrections upwards', async () => {
    const f = await t.stockedItem(5);
    assert.equal((await t.post('/adjustments', t.adminToken, { batch_id: f.batchId, qty_change: 2, reason: 'COUNT_CORRECTION' })).status, 200);
    assert.equal((await batch(f.batchId)).sellable_qty, 7);
  });

  it('never lets stock go below zero, and saves nothing when refused', async () => {
    const f = await t.stockedItem(5);
    const r = await t.post('/adjustments', t.adminToken, { batch_id: f.batchId, qty_change: -6, reason: 'DAMAGED' });
    assert.equal(r.status, 400);
    assert.equal((await batch(f.batchId)).sellable_qty, 5);
    assert.equal((await t.sql('SELECT count(*)::int AS n FROM adjustment WHERE batch_id = $1', [f.batchId]))[0].n, 0);
  });

  it('enforces reason rules', async () => {
    const f = await t.stockedItem(5);
    const adj = (body: object) => t.post('/adjustments', t.adminToken, { batch_id: f.batchId, ...body });
    assert.equal((await adj({ qty_change: 1, reason: 'DAMAGED' })).status, 400, 'damage must reduce');
    assert.equal((await adj({ qty_change: 1, reason: 'EXPIRED' })).status, 400, 'expiry must reduce');
    assert.equal((await adj({ qty_change: -1, reason: 'OTHER' })).status, 400, 'other needs a note');
    assert.equal((await adj({ qty_change: 0, reason: 'COUNT_CORRECTION' })).status, 400);
    assert.equal((await adj({ qty_change: 1.5, reason: 'COUNT_CORRECTION' })).status, 400);
    assert.equal((await adj({ qty_change: -1, reason: 'THEFT' })).status, 400);
    assert.equal((await adj({ qty_change: -1, reason: 'OTHER', note: 'sample to store' })).status, 200);
  });

  it('handles simultaneous adjustments on one batch without overselling', async () => {
    const f = await t.stockedItem(20);
    // 10 people each try to remove 3 boxes at the same moment: only 6 can succeed (18 of 20).
    const results = await Promise.all(Array.from({ length: 10 }, () =>
      t.post('/adjustments', t.adminToken, { batch_id: f.batchId, qty_change: -3, reason: 'DAMAGED' })));
    const ok = results.filter((r) => r.status === 200).length;
    assert.equal(ok, 6);
    assert.equal(results.filter((r) => r.status === 400).length, 4);
    assert.equal((await batch(f.batchId)).sellable_qty, 2);
    assert.equal((await t.sql('SELECT count(*)::int AS n FROM adjustment WHERE batch_id = $1', [f.batchId]))[0].n, 6);
    const [l] = await t.sql("SELECT sum(qty_change)::int AS s FROM stock_ledger WHERE batch_id = $1 AND bucket = 'SELLABLE'", [f.batchId]);
    assert.equal(l.s, 2);
  });
});

describe('expired stock write-off', () => {
  it('lists expired batches holding stock and writes them off to zero', async () => {
    const f = await t.stockedItem(9);
    await expire(f.batchId);
    const list = await t.get('/expired', t.adminToken);
    assert.ok(list.body.some((b: any) => b.id === f.batchId && b.sellable_qty === 9));
    const r = await t.post(`/expired/${f.batchId}/write-off`, t.adminToken);
    assert.equal(r.status, 200);
    assert.equal(r.body.written_off, 9);
    assert.equal((await batch(f.batchId)).sellable_qty, 0);
    assert.ok(!(await t.get('/expired', t.adminToken)).body.some((b: any) => b.id === f.batchId));
    const ledger = (await t.get(`/batches/${f.batchId}/ledger`, t.adminToken)).body.entries;
    assert.equal(ledger.at(-1).reason, 'WRITE_OFF');
  });

  it('refuses to write off a batch that has not expired, or twice', async () => {
    const f = await t.stockedItem(3);
    assert.equal((await t.post(`/expired/${f.batchId}/write-off`, t.adminToken)).status, 400);
    await expire(f.batchId);
    assert.equal((await t.post(`/expired/${f.batchId}/write-off`, t.adminToken)).status, 200);
    assert.equal((await t.post(`/expired/${f.batchId}/write-off`, t.adminToken)).status, 400);
  });
});

describe('pending inspection', () => {
  it('restores a known batch’s boxes from inspection to sellable', async () => {
    const f = await t.stockedItem(10);
    const id = await toInspection(f.batchId, f.skuId, 2);
    assert.equal((await stockRow(f.skuId)).inspection_qty, 2);
    assert.equal((await t.post(`/inspection/${id}/restore`, t.adminToken, {})).status, 200);
    assert.deepEqual(await batch(f.batchId), { sellable_qty: 12, inspection_qty: 0 });
    assert.equal((await stockRow(f.skuId)).inspection_qty, 0);
    const done = await t.get('/inspection?status=RESTORED', t.adminToken);
    assert.ok(done.body.some((x: any) => x.id === id && x.resolved_by === 'Management'));
  });

  it('needs a target batch for unknown-barcode returns: same item + MRP, not expired', async () => {
    const f = await t.stockedItem(10);
    const other = await t.stockedItem(10);
    const id = await toInspection(null, f.skuId, 3);
    assert.equal((await t.post(`/inspection/${id}/restore`, t.adminToken, {})).status, 400);
    assert.equal((await t.post(`/inspection/${id}/restore`, t.adminToken, { batch_id: other.batchId })).status, 400);
    const expired = await t.receive(t.adminToken, f.manufacturerId, [{ item_id: f.itemId, mrp: 150, expiry: month(1), qty: 1 }]);
    await expire(expired.body.batches[0].id);
    assert.equal((await t.post(`/inspection/${id}/restore`, t.adminToken, { batch_id: expired.body.batches[0].id })).status, 400);
    assert.equal((await t.post(`/inspection/${id}/restore`, t.adminToken, { batch_id: f.batchId })).status, 200);
    assert.equal((await batch(f.batchId)).sellable_qty, 13);
  });

  it('writes off inspected boxes; a resolved item cannot be resolved again', async () => {
    const f = await t.stockedItem(10);
    const known = await toInspection(f.batchId, f.skuId, 4);
    const unknown = await toInspection(null, f.skuId, 1);
    assert.equal((await t.post(`/inspection/${known}/write-off`, t.adminToken)).status, 200);
    assert.equal((await t.post(`/inspection/${unknown}/write-off`, t.adminToken)).status, 200);
    assert.deepEqual(await batch(f.batchId), { sellable_qty: 10, inspection_qty: 0 });
    assert.equal((await t.post(`/inspection/${known}/write-off`, t.adminToken)).status, 404);
    assert.equal((await t.post(`/inspection/${known}/restore`, t.adminToken, {})).status, 404);
  });
});

describe('ledger integrity', () => {
  it('every batch balance still equals the sum of its ledger after all the tests above', async () => {
    const r = await t.get('/integrity', t.adminToken);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, []);
  });

  it('detects a balance that was changed without a ledger entry', async () => {
    const f = await t.stockedItem(5);
    await t.sql('UPDATE batch SET sellable_qty = 99 WHERE id = $1', [f.batchId]);
    const r = await t.get('/integrity', t.adminToken);
    assert.equal(r.body.length, 1);
    assert.equal(r.body[0].id, f.batchId);
    assert.equal(r.body[0].ledger_sellable, 5);
    await t.sql('UPDATE batch SET sellable_qty = 5 WHERE id = $1', [f.batchId]);
  });

  it('the database refuses negative balances even if code tried', async () => {
    const f = await t.stockedItem(1);
    await assert.rejects(t.sql('UPDATE batch SET sellable_qty = -1 WHERE id = $1', [f.batchId]), /check constraint/);
  });
});
