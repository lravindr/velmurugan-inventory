import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { month, startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
before(async () => { t = await startTestApp(); });
after(async () => { await t.close(); });

describe('dashboard alerts', () => {
  it('start empty', async () => {
    const a = (await t.get('/alerts', t.adminToken)).body;
    assert.deepEqual(a.near_expiry, []);
    assert.deepEqual(a.low_stock, []);
    assert.equal(a.total_boxes, 0);
    assert.equal(a.stock_value, 0);
  });

  it('counts boxes, item lines and stock value at cost', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    await t.receive(t.adminToken, manufacturerId, [
      { item_id: itemId, mrp: 150, expiry: month(12), qty: 10, cost_per_box: 1000 },
      { item_id: itemId, mrp: 175, expiry: month(12), qty: 5 },
    ]);
    const a = (await t.get('/alerts', t.adminToken)).body;
    assert.equal(a.total_boxes, 15);
    assert.equal(a.skus_in_stock, 2);
    assert.equal(a.stock_value, 10000);
    assert.equal(a.batches_without_cost, 1);
    assert.equal(a.unrated_in_stock, 2);
  });

  it('lists batches expiring within the configured window, soonest first', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    await t.receive(t.adminToken, manufacturerId, [
      { item_id: itemId, mrp: 60, expiry: month(1), qty: 3 },
      { item_id: itemId, mrp: 60, expiry: month(0), qty: 2 },
      { item_id: itemId, mrp: 60, expiry: month(6), qty: 4 },
    ]);
    const a = (await t.get('/alerts', t.adminToken)).body;
    assert.equal(a.near_expiry_days, 60);
    const mine = a.near_expiry.filter((b: any) => b.mrp === 60);
    assert.deepEqual(mine.map((b: any) => b.sellable_qty), [2, 3], 'this month, then next; six months away is not near');
    assert.ok(mine[0].days_left <= mine[1].days_left);

    await t.put('/settings', t.adminToken, { near_expiry_days: '400' });
    const wide = (await t.get('/alerts', t.adminToken)).body.near_expiry.filter((b: any) => b.mrp === 60);
    assert.equal(wide.length, 3);
    await t.put('/settings', t.adminToken, { near_expiry_days: '60' });
  });

  it('does not list expired or empty batches as near expiry, but counts expired ones', async () => {
    const f = await t.stockedItem(4);
    await t.sql('UPDATE batch SET expiry_month = $2::date WHERE id = $1', [f.batchId, `${month(-2)}-01`]);
    const a = (await t.get('/alerts', t.adminToken)).body;
    assert.ok(!a.near_expiry.some((b: any) => b.id === f.batchId));
    assert.equal(a.expired_batches, 1);
  });

  it('lists active items below their minimum stock', async () => {
    const { manufacturerId, itemId } = await t.makeItem({ minStock: 50 });
    const r = await t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 80, expiry: month(12), qty: 49 }]);
    const skuId = r.body.batches[0].sku_id;
    let low = (await t.get('/alerts', t.adminToken)).body.low_stock;
    assert.ok(low.some((s: any) => s.sku_id === skuId && s.available_qty === 49 && s.min_stock === 50));

    const item = (await t.get(`/items?manufacturer_id=${manufacturerId}`, t.adminToken)).body[0];
    await t.put(`/items/${itemId}`, t.adminToken, { manufacturer_id: manufacturerId, name: item.name, item_group: item.item_group, min_stock: 50, active: false });
    low = (await t.get('/alerts', t.adminToken)).body.low_stock;
    assert.ok(!low.some((s: any) => s.sku_id === skuId), 'inactive items are not alerted');
  });

  it('counts pending inspection items', async () => {
    const f = await t.stockedItem(2);
    await t.sql("INSERT INTO inspection_item (sku_id, qty, source) VALUES ($1, 1, 'RETURN_UNKNOWN_BARCODE')", [f.skuId]);
    assert.equal((await t.get('/alerts', t.adminToken)).body.inspection_pending, 1);
  });
});
