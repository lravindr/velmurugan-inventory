import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { currentFy, month, startTestApp, type TestApp } from './helpers.js';

// stockedItem(): 1 batch at MRP 150, rates R1 2000 / R2 1950 / R3 1900.
let t: TestApp;
let rep: Awaited<ReturnType<TestApp['makeUser']>>;
let rep2: Awaited<ReturnType<TestApp['makeUser']>>;
let salesAdmin: Awaited<ReturnType<TestApp['makeUser']>>;

before(async () => {
  t = await startTestApp();
  rep = await t.makeUser('REP');
  rep2 = await t.makeUser('REP');
  salesAdmin = await t.makeUser('SALES_ADMIN');
});
after(async () => { await t.close(); });

const stock = async (skuId: number) => (await t.get('/stock', t.adminToken)).body.find((s: any) => s.sku_id === skuId);
const order = (id: number, token = t.adminToken) => t.get(`/orders/${id}`, token);

describe('drafts', () => {
  it('reserve nothing until submitted', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const d = await t.post('/orders', rep.token, { store_id: storeId, lines: [{ sku_id: f.skuId, qty: 8 }] });
    assert.equal(d.status, 200);
    assert.equal((await stock(f.skuId)).reserved_qty, 0);
    const o = (await order(d.body.id, rep.token)).body;
    assert.equal(o.status, 'DRAFT');
    assert.equal(o.order_no, null);
    assert.equal(o.lines[0].rate, 2000, 'shows the store tier price before submitting');
    assert.equal(o.lines[0].rate_is_locked, false);
  });

  it('merge repeated items and drop zero quantities', async () => {
    const a = await t.stockedItem(10);
    const b = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const d = await t.post('/orders', rep.token, { store_id: storeId, lines: [{ sku_id: a.skuId, qty: 2 }, { sku_id: a.skuId, qty: 3 }, { sku_id: b.skuId, qty: 0 }] });
    const lines = (await order(d.body.id, rep.token)).body.lines;
    assert.deepEqual(lines.map((l: any) => [l.sku_id, l.qty_ordered]), [[a.skuId, 5]]);
  });

  it('reject fractional or negative quantities and inactive stores', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    assert.equal((await t.post('/orders', rep.token, { store_id: storeId, lines: [{ sku_id: f.skuId, qty: 1.5 }] })).status, 400);
    assert.equal((await t.post('/orders', rep.token, { store_id: storeId, lines: [{ sku_id: f.skuId, qty: -1 }] })).status, 400);
    await t.sql('UPDATE store SET active = false WHERE id = $1', [storeId]);
    assert.equal((await t.post('/orders', rep.token, { store_id: storeId })).status, 400);
  });
});

describe('submitting (R1, R2, R21)', () => {
  it('reserves every line, numbers the order and locks the store-tier price', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore(2);
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 4 }]);
    assert.equal(r.status, 200);
    assert.match(r.body.order_no, new RegExp(`^VA/ORD/${currentFy()}/\\d{5}$`));
    const s = await stock(f.skuId);
    assert.deepEqual([s.physical_qty, s.reserved_qty, s.available_qty], [10, 4, 6]);
    const o = (await order(r.orderId, rep.token)).body;
    assert.equal(o.status, 'SUBMITTED');
    assert.equal(o.lines[0].rate, 1950);
    assert.equal(o.lines[0].rate_is_locked, true);
    assert.equal(o.value, 7800);
  });

  it('rejects the whole order when any line is short, and lists the short lines', async () => {
    const plenty = await t.stockedItem(50);
    const scarce = await t.stockedItem(3);
    const { storeId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: plenty.skuId, qty: 5 }, { sku_id: scarce.skuId, qty: 4 }]);
    assert.equal(r.status, 409);
    assert.equal(r.body.details.length, 1);
    assert.deepEqual({ ...r.body.details[0], item: undefined },
      { sku_id: scarce.skuId, item: undefined, mrp: 150, wanted: 4, available: 3, reason: 'not enough stock' });
    assert.equal((await stock(plenty.skuId)).reserved_qty, 0, 'the good line was not reserved either');
    assert.equal((await order(r.orderId, rep.token)).body.status, 'DRAFT', 'stays a draft to fix and resubmit');
  });

  it('refuses MRPs without rates', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const rc = await t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 99, expiry: month(6), qty: 10 }]);
    const { storeId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: rc.body.batches[0].sku_id, qty: 1 }]);
    assert.equal(r.status, 409);
    assert.equal(r.body.details[0].reason, 'rates not set yet');
  });

  it('does not count expired stock as available', async () => {
    const f = await t.stockedItem(10);
    await t.sql('UPDATE batch SET expiry_month = $2::date WHERE id = $1', [f.batchId, `${month(-1)}-01`]);
    const { storeId } = await t.makeStore();
    assert.equal((await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 1 }])).status, 409);
  });

  it('keeps the locked price when rates change later', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore(1);
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 1 }]);
    await t.put(`/skus/${f.skuId}/rates`, t.adminToken, { r1: 2500, r2: 2400, r3: 2300 });
    assert.equal((await order(r.orderId)).body.lines[0].rate, 2000);
  });

  it('never promises the same last boxes twice when two reps submit at once', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const drafts = await Promise.all([rep, rep2, rep, rep2, rep].map((u) =>
      t.post('/orders', u.token, { store_id: storeId, lines: [{ sku_id: f.skuId, qty: 3 }] }).then((d) => ({ u, id: d.body.id }))));
    const results = await Promise.all(drafts.map(({ u, id }) => t.post(`/orders/${id}/submit`, u.token)));
    assert.equal(results.filter((r) => r.status === 200).length, 3, '3 × 3 = 9 of 10 boxes');
    assert.equal(results.filter((r) => r.status === 409).length, 2);
    const s = await stock(f.skuId);
    assert.equal(s.reserved_qty, 9);
    assert.equal(s.available_qty, 1);
  });

  it('cannot submit twice', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 1 }]);
    assert.equal((await t.post(`/orders/${r.orderId}/submit`, rep.token)).status, 400);
    assert.equal((await stock(f.skuId)).reserved_qty, 1);
  });
});

describe('who sees and changes what (R12, R13)', () => {
  it('reps only see their own orders; admins see all', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const mine = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 1 }]);
    const theirs = await t.placeOrder(rep2.token, storeId, [{ sku_id: f.skuId, qty: 1 }]);
    const list = (await t.get('/orders', rep.token)).body.map((o: any) => o.id);
    assert.ok(list.includes(mine.orderId));
    assert.ok(!list.includes(theirs.orderId));
    assert.equal((await order(theirs.orderId, rep.token)).status, 404);
    assert.equal((await t.post(`/orders/${theirs.orderId}/cancel`, rep.token)).status, 404);
    assert.equal((await t.put(`/orders/${theirs.orderId}/lines`, rep.token, { lines: [] })).status, 404);
    const all = (await t.get('/orders', salesAdmin.token)).body.map((o: any) => o.id);
    assert.ok(all.includes(mine.orderId) && all.includes(theirs.orderId));
  });

  it('warehouse staff cannot take orders', async () => {
    const wh = await t.makeUser('WAREHOUSE');
    const { storeId } = await t.makeStore();
    assert.equal((await t.post('/orders', wh.token, { store_id: storeId })).status, 403);
    assert.equal((await t.get('/orders', wh.token)).status, 403);
  });

  it('a rep can change a submitted order, all-or-nothing, until it is on a load', async () => {
    const a = await t.stockedItem(10);
    const b = await t.stockedItem(2);
    const { storeId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: a.skuId, qty: 4 }]);
    // More of a, add b beyond stock: rejected, nothing changes.
    const bad = await t.put(`/orders/${r.orderId}/lines`, rep.token, { lines: [{ sku_id: a.skuId, qty: 6 }, { sku_id: b.skuId, qty: 5 }] });
    assert.equal(bad.status, 409);
    assert.equal((await stock(a.skuId)).reserved_qty, 4);
    // Within stock: applied.
    const ok = await t.put(`/orders/${r.orderId}/lines`, rep.token, { lines: [{ sku_id: a.skuId, qty: 6 }, { sku_id: b.skuId, qty: 2 }] });
    assert.equal(ok.status, 200);
    assert.equal((await stock(a.skuId)).reserved_qty, 6);
    assert.equal((await stock(b.skuId)).reserved_qty, 2);
    // Reduce: the rest is released.
    await t.put(`/orders/${r.orderId}/lines`, rep.token, { lines: [{ sku_id: a.skuId, qty: 1 }] });
    assert.equal((await stock(a.skuId)).reserved_qty, 1);
    assert.equal((await stock(b.skuId)).reserved_qty, 0);
  });

  it('cancelling releases the reservation', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 7 }]);
    assert.equal((await t.post(`/orders/${r.orderId}/cancel`, rep.token)).status, 200);
    assert.equal((await stock(f.skuId)).reserved_qty, 0);
    assert.equal((await order(r.orderId, rep.token)).body.status, 'CANCELLED');
    assert.equal((await t.post(`/orders/${r.orderId}/cancel`, rep.token)).status, 400);
  });

  it('once on a load, the rep is locked out but a Sales Admin can still change the unplanned part', async () => {
    const f = await t.stockedItem(20);
    const { storeId, districtId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 10 }]);
    const load = await t.post('/loads', salesAdmin.token, { district_id: districtId, vehicle_no: 'tn29x1', driver_name: 'Murugan' });
    await t.post(`/loads/${load.body.id}/orders`, salesAdmin.token, { order_ids: [r.orderId] });
    const detail = (await t.get(`/loads/${load.body.id}`, salesAdmin.token)).body;
    await t.put(`/loads/${load.body.id}/lines/${detail.lines[0].id}`, salesAdmin.token, { planned_qty: 6 });

    assert.equal((await order(r.orderId, rep.token)).body.can_change, false);
    assert.equal((await t.put(`/orders/${r.orderId}/lines`, rep.token, { lines: [{ sku_id: f.skuId, qty: 8 }] })).status, 403);
    assert.equal((await t.post(`/orders/${r.orderId}/cancel`, rep.token)).status, 403);

    const below = await t.put(`/orders/${r.orderId}/lines`, salesAdmin.token, { lines: [{ sku_id: f.skuId, qty: 5 }] });
    assert.equal(below.status, 409, 'cannot go below the 6 on the truck');
    assert.match(below.body.details[0].reason, /already on a truck load/);
    assert.equal((await t.put(`/orders/${r.orderId}/lines`, salesAdmin.token, { lines: [{ sku_id: f.skuId, qty: 7 }] })).status, 200);
    assert.equal((await stock(f.skuId)).reserved_qty, 7);
    assert.equal((await t.post(`/orders/${r.orderId}/cancel`, salesAdmin.token)).status, 400, 'cannot cancel while on a load');
  });
});

describe('automatic reduction when stock drops (R14, R31)', () => {
  it('cuts the newest orders first and notifies the rep and admins', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const older = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 6 }]);
    const newer = await t.placeOrder(rep2.token, storeId, [{ sku_id: f.skuId, qty: 4 }]);
    const r = await t.post('/adjustments', t.adminToken, { batch_id: f.batchId, qty_change: -3, reason: 'DAMAGED' });
    assert.equal(r.status, 200);
    assert.equal(r.body.orders_reduced.length, 1);
    assert.equal(r.body.orders_reduced[0].order_id, newer.orderId);
    assert.equal(r.body.orders_reduced[0].qty, 3);
    const s = await stock(f.skuId);
    assert.deepEqual([s.physical_qty, s.reserved_qty], [7, 7]);
    assert.equal((await order(older.orderId)).body.lines[0].open_qty, 6, 'older order untouched');
    const n = (await order(newer.orderId)).body;
    assert.equal(n.lines[0].open_qty, 1);
    assert.equal(n.lines[0].auto_reduced, 3);
    const notes = (await t.get('/notifications', rep2.token)).body;
    assert.match(notes[0].message, /reduced by 3 box/);
    assert.equal(notes[0].read_at, null);
    assert.ok((await t.get('/notifications', salesAdmin.token)).body.some((x: any) => x.order_id === newer.orderId));
    assert.ok(!(await t.get('/notifications', rep.token)).body.some((x: any) => x.order_id === newer.orderId), 'other rep not told');
    await t.post('/notifications/read', rep2.token);
    assert.notEqual((await t.get('/notifications', rep2.token)).body[0].read_at, null);
  });

  it('cancels an order completely when everything is cut', async () => {
    const f = await t.stockedItem(5);
    const { storeId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 5 }]);
    await t.post('/adjustments', t.adminToken, { batch_id: f.batchId, qty_change: -5, reason: 'COUNT_CORRECTION' });
    assert.equal((await order(r.orderId)).body.status, 'CANCELLED');
  });

  it('runs for expired batches through the reconcile job', async () => {
    const f = await t.stockedItem(8);
    const { storeId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 8 }]);
    await t.sql('UPDATE batch SET expiry_month = $2::date WHERE id = $1', [f.batchId, `${month(-1)}-01`]);
    const job = await t.post('/jobs/reconcile', t.adminToken);
    assert.ok(job.body.orders_reduced.some((x: any) => x.order_id === r.orderId && x.qty === 8));
    assert.equal((await stock(f.skuId)).reserved_qty, 0);
  });

  it('does not cut boxes already planned on a truck', async () => {
    const f = await t.stockedItem(10);
    const { storeId, districtId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 10 }]);
    const load = await t.post('/loads', t.adminToken, { district_id: districtId, vehicle_no: 'A', driver_name: 'B' });
    await t.post(`/loads/${load.body.id}/orders`, t.adminToken, { order_ids: [r.orderId] });
    const line = (await t.get(`/loads/${load.body.id}`, t.adminToken)).body.lines[0];
    await t.put(`/loads/${load.body.id}/lines/${line.id}`, t.adminToken, { planned_qty: 7 });
    await t.post('/adjustments', t.adminToken, { batch_id: f.batchId, qty_change: -5, reason: 'DAMAGED' });
    const l = (await order(r.orderId)).body.lines[0];
    assert.equal(l.open_qty, 7, 'only the 3 unplanned boxes could be cut');
    assert.equal(l.auto_reduced, 3);
  });
});

describe('order catalogue for reps', () => {
  it('shows only rated, in-stock items at the store’s own price', async () => {
    const f = await t.stockedItem(10);
    const { manufacturerId, itemId } = await t.makeItem();
    await t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 77, expiry: month(6), qty: 5 }]);  // unrated
    const empty = await t.stockedItem(1);
    await t.post('/adjustments', t.adminToken, { batch_id: empty.batchId, qty_change: -1, reason: 'DAMAGED' });
    const { storeId } = await t.makeStore(3);
    const items = (await t.get(`/order-items?store_id=${storeId}`, rep.token)).body;
    const mine = items.find((x: any) => x.sku_id === f.skuId);
    assert.equal(mine.rate, 1900);
    assert.equal(mine.available_qty, 10);
    assert.ok(!('r1' in mine), 'other tiers are not exposed');
    assert.ok(!items.some((x: any) => x.manufacturer_id === manufacturerId), 'unrated MRP hidden');
    assert.ok(!items.some((x: any) => x.sku_id === empty.skuId), 'no stock hidden');
  });

  it('flags orders older than the stale setting', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 1 }]);
    await t.sql("UPDATE sales_order SET submitted_at = now() - interval '8 days' WHERE id = $1", [r.orderId]);
    const stale = (await t.get('/orders?stale=true', t.adminToken)).body;
    assert.ok(stale.some((o: any) => o.id === r.orderId && o.stale));
  });
});
