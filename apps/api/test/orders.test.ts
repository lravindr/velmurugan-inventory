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
  salesAdmin = await t.makeUser('ADMIN');
});
after(async () => { await t.close(); });

const stock = async (skuId: number) => (await t.get('/stock', t.adminToken)).body.find((s: any) => s.sku_id === skuId);
const order = (id: number, token = t.adminToken) => t.get(`/orders/${id}`, token);

describe('an order reserves the moment a line is added (R1, R2, R21)', () => {
  it('a new order is live at once: numbered, every line reserved, the store-tier price locked', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore(2);
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 4 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.order_no, new RegExp(`^VA/ORD/${currentFy()}/\\d{5}$`));
    const s = await stock(f.skuId);
    assert.deepEqual([s.physical_qty, s.reserved_qty, s.available_qty], [10, 4, 6], 'others see it at once');
    const o = (await order(r.orderId, rep.token)).body;
    assert.deepEqual([o.status, o.lines[0].rate, o.lines[0].rate_is_locked, Number(o.value)], ['SUBMITTED', 1950, true, 7800]);
    assert.equal(o.can_change, true);
  });

  it('each change is reserved or released at once; more than is free is refused and nothing changes', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, []);
    const set = (qty: number) => t.put(`/orders/${r.orderId}/lines`, rep.token, { lines: [{ sku_id: f.skuId, qty }] });
    assert.equal((await set(2)).status, 200);
    assert.equal((await stock(f.skuId)).reserved_qty, 2);
    assert.equal((await set(5)).status, 200);
    assert.equal((await stock(f.skuId)).reserved_qty, 5);
    const over = await set(12);
    assert.equal(over.status, 409);
    assert.equal(over.body.details[0].reason, 'not enough stock');
    assert.equal((await stock(f.skuId)).reserved_qty, 5, 'unchanged');
    assert.equal((await set(3)).status, 200);
    const line = (await order(r.orderId, rep.token)).body.lines[0];
    assert.deepEqual([line.qty_ordered, line.qty_cancelled], [3, 0], 'a change just changes the quantity, no history');
    assert.equal((await set(0)).status, 200);
    assert.equal((await stock(f.skuId)).reserved_qty, 0, '0 removes the line and releases it');
    assert.equal((await order(r.orderId, rep.token)).body.lines.length, 0);
  });

  it('merges repeated items and drops zero quantities', async () => {
    const a = await t.stockedItem(10);
    const b = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const d = await t.post('/orders', rep.token, { store_id: storeId, lines: [{ sku_id: a.skuId, qty: 2 }, { sku_id: a.skuId, qty: 3 }, { sku_id: b.skuId, qty: 0 }] });
    const lines = (await order(d.body.id, rep.token)).body.lines;
    assert.deepEqual(lines.map((l: any) => [l.sku_id, l.qty_ordered]), [[a.skuId, 5]]);
  });

  it('rejects fractional or negative quantities and archived stores', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    assert.equal((await t.post('/orders', rep.token, { store_id: storeId, lines: [{ sku_id: f.skuId, qty: 1.5 }] })).status, 400);
    assert.equal((await t.post('/orders', rep.token, { store_id: storeId, lines: [{ sku_id: f.skuId, qty: -1 }] })).status, 400);
    await t.post(`/stores/${storeId}/archive`, t.adminToken, { reason: 'CLOSED' });
    assert.equal((await t.post('/orders', rep.token, { store_id: storeId })).status, 400);
  });

  it('a change with any short line is refused whole, listing the short lines', async () => {
    const plenty = await t.stockedItem(50);
    const scarce = await t.stockedItem(3);
    const { storeId } = await t.makeStore();
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: plenty.skuId, qty: 5 }, { sku_id: scarce.skuId, qty: 4 }]);
    assert.equal(r.status, 409);
    assert.equal(r.body.details.length, 1);
    assert.deepEqual({ ...r.body.details[0], item: undefined },
      { sku_id: scarce.skuId, item: undefined, mrp: 150, wanted: 4, available: 3, reason: 'not enough stock' });
    assert.equal((await stock(plenty.skuId)).reserved_qty, 0, 'the good line was not reserved either');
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

  it('a later truck approved at a higher R1 prices new orders (old stock included); placed orders keep their price', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore(1);
    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 1 }]);
    await t.receiveApproved(f.manufacturerId, [{ item_id: f.itemId, mrp: 150, expiry: month(12), qty: 10 }], { r1: 2010, r2: 1950, r3: 1900 });
    assert.equal((await order(r.orderId)).body.lines[0].rate, 2000, 'the placed order keeps X');
    const next = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 15 }]);
    assert.equal(next.status, 200, 'old and new boxes together');
    assert.equal((await order(next.orderId)).body.lines[0].rate, 2010, 'a new order is at X+10');
  });

  it('never promises the same last units twice when several reps order at once — stock never goes below zero', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const results = await Promise.all([rep, rep2, rep, rep2, rep].map((u) => t.placeOrder(u.token, storeId, [{ sku_id: f.skuId, qty: 3 }])));
    assert.equal(results.filter((r) => r.status === 200).length, 3, '3 × 3 = 9 of 10');
    assert.equal(results.filter((r) => r.status === 409).length, 2);
    const s = await stock(f.skuId);
    assert.deepEqual([s.reserved_qty, s.available_qty], [9, 1]);
  });
});

describe('who sees and changes what (R12, R13)', () => {
  it('a rep sees only the orders they took; Admins and the Super Admin see all (R12)', async () => {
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
    for (const tok of [salesAdmin.token, t.adminToken]) {
      const all = (await t.get('/orders', tok)).body.map((o: any) => o.id);
      assert.ok(all.includes(mine.orderId) && all.includes(theirs.orderId), 'Admins and the Super Admin see every order');
    }
  });

  it('warehouse staff cannot take orders', async () => {
    const wh = await t.makeUser('RECEIVING');
    const { storeId } = await t.makeStore();
    assert.equal((await t.post('/orders', wh.token, { store_id: storeId })).status, 403);
    assert.equal((await t.get('/orders', wh.token)).status, 403);
  });

  it('the rep changes or cancels an order only until its Delivery Note; then it is with the Delivery Agent (R13)', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const gone = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 2 }]);
    assert.equal((await t.post(`/orders/${gone.orderId}/cancel`, rep.token)).status, 200, 'an open order can be cancelled');
    assert.equal((await order(gone.orderId)).body.status, 'CANCELLED');
    assert.equal((await stock(f.skuId)).reserved_qty, 0, 'its stock is released');

    const r = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 3 }]);
    assert.equal((await t.put(`/orders/${r.orderId}/lines`, rep.token, { lines: [{ sku_id: f.skuId, qty: 4 }] })).status, 200);
    const dn = await t.post(`/orders/${r.orderId}/delivery-note`, rep.token);
    assert.equal(dn.status, 200, JSON.stringify(dn.body));
    assert.match(dn.body.load_no, /\/DN\//);
    for (const tok of [rep.token, t.adminToken]) {
      const edit = await t.put(`/orders/${r.orderId}/lines`, tok, { lines: [{ sku_id: f.skuId, qty: 1 }] });
      assert.equal(edit.status, 409);
      assert.match(edit.body.error, /with the Delivery Agent/);
      assert.equal((await t.post(`/orders/${r.orderId}/cancel`, tok)).status, 409);
    }
    assert.equal((await t.post(`/orders/${r.orderId}/delivery-note`, rep.token)).status, 409, 'one Delivery Note per order');
    const o = (await order(r.orderId, rep.token)).body;
    assert.deepEqual([o.can_change, o.can_hand_off, o.delivery_note_status], [false, false, 'OPEN']);
    assert.equal((await stock(f.skuId)).reserved_qty, 4, 'still reserved');
    const empty = await t.placeOrder(rep.token, storeId, []);
    assert.equal((await t.post(`/orders/${empty.orderId}/delivery-note`, rep.token)).status, 400, 'nothing to deliver');
  });
});

describe('pending by area (R12b)', () => {
  it('groups every order not invoiced yet by area and stage, for the Admin and Super Admin only', async () => {
    const f = await t.stockedItem(50);
    const agent = await t.makeUser('DELIVERY');
    const { storeId, districtId } = await t.makeStore(1, 'PENDING DISTRICT');
    const second = await t.makeStore(1, 'PENDING DISTRICT');
    const place = async (store: number, qty: number, who = rep) => (await t.placeOrder(who.token, store, [{ sku_id: f.skuId, qty }])).orderId;
    const note = async (id: number) => (await t.post(`/orders/${id}/delivery-note`, rep.token)).body.id;
    const scan = async (dn: number) => assert.equal((await t.post(`/loads/${dn}/scan`, agent.token, { barcode: f.barcode })).status, 200);
    const noNote = await place(storeId, 2, rep2);
    const waiting = await place(storeId, 3);
    await note(waiting);
    const loading = await place(second.storeId, 4);
    await scan(await note(loading));
    const loaded = await place(storeId, 1);
    const dn = await note(loaded);
    await scan(dn);
    assert.equal((await t.post(`/loads/${dn}/confirm`, agent.token)).status, 200);
    const invoiced = await place(storeId, 1);
    await t.deliver(rep.token, agent.token, invoiced, { [f.barcode]: 1 });
    const cancelled = await place(storeId, 1);
    assert.equal((await t.post(`/orders/${cancelled}/cancel`, rep.token)).status, 200);
    // Another area of the same district is its own row.
    const area2 = (await t.post('/areas', t.adminToken, { district_id: districtId, name: 'PENDING AREA 2' })).body.id;
    const store3 = (await t.post('/stores', t.adminToken, { name: t.unique('Store '), area_id: area2, rate_tier: 1, distance: 'NEAR' })).body.id;
    const elsewhere = await place(store3, 5);

    for (const token of [salesAdmin.token, t.adminToken]) {
      const r = await t.get(`/orders/by-area?district_id=${districtId}`, token);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.length, 2);
      const a = r.body.find((x: any) => x.area === 'PENDING DISTRICT TOWN');
      assert.deepEqual([a.stores, a.no_note, a.waiting, a.loading, a.to_invoice, a.units, a.value], [2, 1, 1, 1, 1, 10, 20000]);
      assert.deepEqual(a.orders.map((o: any) => o.id), [noNote, waiting, loading, loaded], 'oldest first; not the invoiced or cancelled ones');
      assert.deepEqual(r.body.find((x: any) => x.area === 'PENDING AREA 2').orders.map((o: any) => o.id), [elsewhere]);
    }
    assert.ok((await t.get('/orders/by-area', salesAdmin.token)).body.length >= 2, 'all districts');
    for (const u of [rep, agent, await t.makeUser('RECEIVING')]) assert.equal((await t.get('/orders/by-area', u.token)).status, 403);
  });
});

describe('automatic reduction when stock drops (R14, R31)', () => {
  it('cuts the newest orders first and notifies the rep and the admins', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const older = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 6 }]);
    const newer = await t.placeOrder(rep2.token, storeId, [{ sku_id: f.skuId, qty: 4 }]);
    const cuts = await t.changeStock(f.batchId, -3);
    assert.equal(cuts.length, 1);
    assert.equal(cuts[0].order_id, newer.orderId);
    assert.equal(cuts[0].qty, 3);
    const s = await stock(f.skuId);
    assert.deepEqual([s.physical_qty, s.reserved_qty], [7, 7]);
    assert.equal((await order(older.orderId)).body.lines[0].open_qty, 6, 'older order untouched');
    const n = (await order(newer.orderId)).body;
    assert.equal(n.lines[0].open_qty, 1);
    assert.equal(n.lines[0].auto_reduced, 3);
    const notes = (await t.get('/notifications', rep2.token)).body;
    assert.match(notes[0].message, /reduced by 3 unit/);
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
    await t.changeStock(f.batchId, -5);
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

  it('does not cut units already on a Delivery Note', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const handed = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 6 }]);
    await t.post(`/orders/${handed.orderId}/delivery-note`, rep.token);
    const open = await t.placeOrder(rep2.token, storeId, [{ sku_id: f.skuId, qty: 4 }]);
    await t.changeStock(f.batchId, -5);
    assert.equal((await order(handed.orderId)).body.lines[0].open_qty, 6, 'the Delivery Note is untouched');
    assert.equal((await order(open.orderId)).body.lines[0].auto_reduced, 4);
  });
});

describe('order catalogue for reps', () => {
  it('shows only rated, in-stock items at the store’s own price', async () => {
    const f = await t.stockedItem(10);
    const { manufacturerId, itemId } = await t.makeItem();
    await t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 77, expiry: month(6), qty: 5 }]);  // unrated
    const empty = await t.stockedItem(1);
    await t.changeStock(empty.batchId, -1);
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
