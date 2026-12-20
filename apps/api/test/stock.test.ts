import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { month, startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
before(async () => { t = await startTestApp(); });
after(async () => { await t.close(); });

const stockRow = async (skuId: number) => (await t.get('/stock', t.adminToken)).body.find((s: any) => s.sku_id === skuId);
const batch = async (id: number) => (await t.sql('SELECT sellable_qty, inspection_qty FROM batch WHERE id = $1', [id]))[0];
const expire = (batchId: number) => t.sql('UPDATE batch SET expiry_month = $2::date WHERE id = $1', [batchId, `${month(-1)}-01`]);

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
    // An MRP whose stock has all gone (MRPs only ever come from receiving).
    const [{ id: sku }] = await t.sql('INSERT INTO sku (item_id, mrp) VALUES ($1, 99) RETURNING id', [itemId]);
    assert.ok((await t.get('/stock', t.adminToken)).body.some((s: any) => s.sku_id === sku));
    assert.ok(!(await t.get('/stock?in_stock=true', t.adminToken)).body.some((s: any) => s.sku_id === sku));
  });
});

describe('near expiry and expired stock write-off', () => {
  it('lists expired batches holding stock first, and writes them off to zero', async () => {
    const f = await t.stockedItem(9);
    await expire(f.batchId);
    const near = (await t.get('/near-expiry', t.adminToken)).body;
    const row = near.batches.find((b: any) => b.id === f.batchId);
    assert.ok(row && row.sellable_qty === 9 && row.expired && row.days_left <= 0);
    assert.ok(near.batches[0].expired, 'expired batches come first');
    const r = await t.post(`/expired/${f.batchId}/write-off`, t.adminToken);
    assert.equal(r.status, 200);
    assert.equal(r.body.written_off, 9);
    assert.equal((await batch(f.batchId)).sellable_qty, 0);
    assert.ok(!(await t.get('/near-expiry', t.adminToken)).body.batches.some((b: any) => b.id === f.batchId));
    const ledger = (await t.get(`/batches/${f.batchId}/ledger`, t.adminToken)).body.entries;
    assert.equal(ledger.at(-1).reason, 'WRITE_OFF');
  });

  it('lists batches expiring within the chosen days, soonest first; Super Admin only', async () => {
    const soon = await t.stockedItem(2);
    await t.sql('UPDATE batch SET expiry_month = $2::date WHERE id = $1', [soon.batchId, `${month(1)}-01`]);
    const far = await t.stockedItem(2);   // expires in 12 months
    const within = async (days: number) => (await t.get(`/near-expiry?days=${days}`, t.adminToken)).body.batches.map((b: any) => b.id);
    assert.ok((await within(70)).includes(soon.batchId));
    assert.ok(!(await within(70)).includes(far.batchId));
    assert.ok((await within(400)).includes(far.batchId));
    const all = (await t.get('/near-expiry?days=400', t.adminToken)).body.batches;
    assert.deepEqual(all.map((b: any) => b.days_left), [...all.map((b: any) => b.days_left)].sort((a: number, b: number) => a - b));
    assert.equal((await t.get('/near-expiry', t.adminToken)).body.days, 60, 'defaults to the near-expiry setting');
    for (const role of ['ADMIN', 'RECEIVING', 'DELIVERY', 'REP'] as const) {
      const u = await t.makeUser(role);
      assert.equal((await t.get('/near-expiry', u.token)).status, 403, role);
    }
    assert.equal((await t.get('/expired', t.adminToken)).status, 404, 'the old Expired list is gone');
  });

  it('refuses to write off a batch that has not expired, or twice', async () => {
    const f = await t.stockedItem(3);
    assert.equal((await t.post(`/expired/${f.batchId}/write-off`, t.adminToken)).status, 400);
    await expire(f.batchId);
    assert.equal((await t.post(`/expired/${f.batchId}/write-off`, t.adminToken)).status, 200);
    assert.equal((await t.post(`/expired/${f.batchId}/write-off`, t.adminToken)).status, 400);
  });
});

describe('stock for Sales Reps', () => {
  it('a rep sees only items with boxes free to order; others see everything', async () => {
    const rep = await t.makeUser('REP');
    const f = await t.stockedItem(3);
    const listed = async (tok: string) => (await t.get(`/stock?manufacturer_id=${f.manufacturerId}`, tok)).body.some((s: any) => s.sku_id === f.skuId);
    assert.equal(await listed(rep.token), true);
    const { storeId } = await t.makeStore();
    await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 3 }]);   // all 3 reserved: nothing left to order
    assert.equal(await listed(rep.token), false);
    assert.equal(await listed(t.adminToken), true, 'the admins still see it');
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

describe('writing off units with old labels (R29a)', () => {
  it('the Super Admin scans an old per-unit label and that one unit leaves stock', async () => {
    const f = await t.stockedItem(3);
    const [old] = await t.boxCodes(f.barcode);
    const r = await t.post('/old-labels/write-off', t.adminToken, { code: old });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.batch, f.barcode);
    assert.equal((await t.sql('SELECT sellable_qty FROM batch WHERE id = $1', [f.batchId]))[0].sellable_qty, 2);
    assert.equal((await t.sql('SELECT status FROM box WHERE code = $1', [old]))[0].status, 'WRITTEN_OFF');
    assert.equal((await t.post('/old-labels/write-off', t.adminToken, { code: old })).status, 409, 'once');
    const current = await t.post('/old-labels/write-off', t.adminToken, { code: f.barcode });
    assert.equal(current.status, 400, 'a current batch label is not written off here');
    assert.match(current.body.error, /current batch label/);
    const wh = await t.makeUser('RECEIVING');
    assert.equal((await t.post('/old-labels/write-off', wh.token, { code: old })).status, 403, 'Super Admin only');
    assert.equal((await t.get('/integrity', t.adminToken)).body.length, 0);
  });
});
