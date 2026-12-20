import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { currentFy, month, startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
let rep: Awaited<ReturnType<TestApp['makeUser']>>;
let wh: Awaited<ReturnType<TestApp['makeUser']>>;
let admin: Awaited<ReturnType<TestApp['makeUser']>>;

before(async () => {
  t = await startTestApp();
  rep = await t.makeUser('REP');
  admin = await t.makeUser('DELIVERY');   // plans, scans and closes their own loads (R4a)
  wh = admin;
});
after(async () => { await t.close(); });

const stock = async (skuId: number) => (await t.get('/stock', t.adminToken)).body.find((s: any) => s.sku_id === skuId);
const newLoad = async (districtId: number) =>
  (await t.post('/loads', admin.token, { district_id: districtId, vehicle_no: 'tn29ab1234', driver_name: 'Murugan' })).body.id as number;
const detail = async (loadId: number) => (await t.get(`/loads/${loadId}`, admin.token)).body;
// Tests say "scan 3 boxes of this batch"; each box is its own scan (R29a).
const scan = (loadId: number, barcode: string, qty = 1, token = wh.token) => t.scanBoxes(loadId, token, barcode, qty);

describe('planning', () => {
  it('shows districts with reserved orders waiting', async () => {
    const f = await t.stockedItem(10);
    const { storeId, districtId } = await t.makeStore(1, 'KRISHNAGIRI');
    await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 4 }]);
    const ov = (await t.get('/dispatch/overview', admin.token)).body.find((d: any) => d.district_id === districtId);
    assert.equal(ov.stores, 1);
    assert.equal(ov.boxes, 4);
    assert.equal(ov.value, 8000);
    assert.equal(ov.open_loads, 0);
  });

  it('creates numbered loads with vehicle and driver', async () => {
    const { districtId } = await t.makeStore();
    const r = await t.post('/loads', admin.token, { district_id: districtId, vehicle_no: 'tn07w5177', driver_name: 'Ravi' });
    assert.match(r.body.load_no, new RegExp(`^VA/LOAD/${currentFy()}/\\d{5}$`));
    const d = await detail(r.body.id);
    assert.equal(d.vehicle_no, 'TN07W5177');
    assert.equal(d.status, 'OPEN');
    assert.equal((await t.post('/loads', admin.token, { district_id: districtId, vehicle_no: '', driver_name: 'X' })).status, 400);
    assert.equal((await t.post('/loads', admin.token, { district_id: districtId, vehicle_no: 'X', driver_name: '' })).status, 400);
  });

  it('only takes submitted orders from the same district', async () => {
    const f = await t.stockedItem(10);
    const here = await t.makeStore(1, 'SALEM');
    const there = await t.makeStore(1, 'ERODE');
    const loadId = await newLoad(here.districtId);
    const other = await t.placeOrder(rep.token, there.storeId, [{ sku_id: f.skuId, qty: 1 }]);
    assert.equal((await t.post(`/loads/${loadId}/orders`, admin.token, { order_ids: [other.orderId] })).status, 400);
    const draft = await t.post('/orders', rep.token, { store_id: here.storeId, lines: [{ sku_id: f.skuId, qty: 1 }] });
    assert.equal((await t.post(`/loads/${loadId}/orders`, admin.token, { order_ids: [draft.body.id] })).status, 400);
    const cands = (await t.get(`/loads/${loadId}/candidates`, admin.token)).body;
    assert.ok(!cands.some((c: any) => c.order_id === other.orderId));
  });

  it('never plans more than an order line’s open quantity across trucks', async () => {
    const f = await t.stockedItem(10);
    const { storeId, districtId } = await t.makeStore(1, 'THENI');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 5 }]);
    const a = await newLoad(districtId);
    const b = await newLoad(districtId);
    assert.equal((await t.post(`/loads/${a}/orders`, admin.token, { order_ids: [o.orderId] })).status, 200);
    assert.equal((await t.post(`/loads/${b}/orders`, admin.token, { order_ids: [o.orderId] })).status, 400, 'nothing left to load');
    assert.ok(!(await t.get(`/loads/${b}/candidates`, admin.token)).body.some((c: any) => c.order_id === o.orderId));
    // Splitting frees the rest for the second truck (R4).
    const line = (await detail(a)).lines[0];
    await t.put(`/loads/${a}/lines/${line.id}`, admin.token, { planned_qty: 3 });
    assert.equal((await t.post(`/loads/${b}/orders`, admin.token, { order_ids: [o.orderId] })).status, 200);
    assert.equal((await detail(b)).lines[0].planned_qty, 2);
    assert.equal((await stock(f.skuId)).reserved_qty, 5, 'planning does not change the reservation');
    const lineB = (await detail(b)).lines[0];
    const over = await t.put(`/loads/${b}/lines/${lineB.id}`, admin.token, { planned_qty: 3 });
    assert.equal(over.status, 400, '3 on truck A + 3 on truck B would exceed the 5 ordered');
    assert.match(over.body.error, /Only 2 unit/);
  });

  it('two planners adding the same order to two trucks at once never double-plan it', async () => {
    const f = await t.stockedItem(10);
    const { storeId, districtId } = await t.makeStore(1, 'CUDDALORE');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 6 }]);
    const [a, b] = [await newLoad(districtId), await newLoad(districtId)];
    const res = await Promise.all([a, b].map((l) => t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] })));
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 400]);
    const planned = (await detail(a)).lines.concat((await detail(b)).lines).reduce((s: number, l: any) => s + l.planned_qty, 0);
    assert.equal(planned, 6);
  });

  it('only the Delivery Agent (and Super Admin) plans, scans and closes trucks (R4a)', async () => {
    const { districtId } = await t.makeStore();
    for (const kind of ['ADMIN', 'RECEIVING', 'REP'] as const) {
      const u = await t.makeUser(kind);
      assert.equal((await t.post('/loads', u.token, { district_id: districtId, vehicle_no: 'A', driver_name: 'B' })).status, 403, kind);
      assert.equal((await t.get('/dispatch/overview', u.token)).status, 403, kind);
    }
    const loadId = await newLoad(districtId);
    assert.equal((await t.get(`/loads/${loadId}`, wh.token)).status, 200);
    assert.equal((await t.get('/dispatch/overview', wh.token)).status, 200);
    assert.equal((await t.get(`/loads/${loadId}`, rep.token)).status, 403);
  });
});

describe('scanning boxes onto the truck', () => {
  it("a Delivery Agent sees and works only on their own trucks and invoices", async () => {
    const other = await t.makeUser('DELIVERY');
    const f = await t.stockedItem(2);
    const { storeId, districtId } = await t.makeStore();
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 1 }]);
    const l = await newLoad(districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] });
    assert.ok(!(await t.get('/loads', other.token)).body.some((x: any) => x.id === l));
    for (const r of [t.get(`/loads/${l}`, other.token), t.get(`/loads/${l}/delivery-note`, other.token),
                     t.post(`/loads/${l}/scan`, other.token, { barcode: (await t.boxCodes(f.barcode))[0] }), t.post(`/loads/${l}/close`, other.token)]) {
      assert.equal((await r).status, 404);
    }
    await scan(l, f.barcode, 1);
    const inv = (await t.post(`/loads/${l}/close`, admin.token)).body.invoices[0];
    assert.ok(!(await t.get('/invoices', other.token)).body.some((x: any) => x.id === inv.id));
    assert.equal((await t.get(`/invoices/${inv.id}`, other.token)).status, 404);
    assert.equal((await t.get(`/invoices/${inv.id}`, admin.token)).status, 200);
    assert.ok((await t.get('/loads', t.adminToken)).body.some((x: any) => x.id === l), 'the Super Admin sees all');
  });

  it('the Delivery Note lists the oldest barcodes first; a different box of the same item + MRP is a recorded swap (R36a)', async () => {
    const f = await t.stockedItem(5);                    // expires in 12 months
    const older = (await t.receive(t.adminToken, f.manufacturerId, [{ item_id: f.itemId, mrp: 150, expiry: month(3), qty: 5 }])).body.batches[0];
    const { storeId, districtId } = await t.makeStore();
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 4 }]);
    const l = await newLoad(districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] });
    const note = async () => (await t.get(`/loads/${l}/delivery-note`, wh.token)).body.items.find((x: any) => x.sku_id === f.skuId);
    assert.deepEqual((await note()).to_load.map((x: any) => [x.barcode, x.qty]), [[older.barcode, 4]]);

    const swap = await t.scanBoxes(l, wh.token, f.barcode, 1);
    assert.equal(swap.status, 200, JSON.stringify(swap.body));
    assert.equal(swap.body.swapped_for, older.barcode);
    const asNoted = await t.scanBoxes(l, wh.token, older.barcode, 3);
    assert.equal(asNoted.body.swapped_for, null);
    const n = await note();
    assert.deepEqual(n.to_load, []);
    assert.deepEqual(n.loaded.map((x: any) => [x.barcode, x.qty, x.swapped_from]).sort(),
      [[f.barcode, 1, older.barcode], [older.barcode, 3, null]].sort());
    const other = await t.stockedItem(5);
    assert.equal((await t.scanBoxes(l, wh.token, other.barcode, 1)).status, 400, 'a different item is never a swap');
  });

  let f: Awaited<ReturnType<TestApp['stockedItem']>>;
  let loadId: number, storeA: number, storeB: number;

  before(async () => {
    f = await t.stockedItem(10);
    const a = await t.makeStore(1, 'MADURAI');
    const b = await t.makeStore(1, 'MADURAI');
    storeA = a.storeId; storeB = b.storeId;
    const o1 = await t.placeOrder(rep.token, storeA, [{ sku_id: f.skuId, qty: 3 }]);
    const o2 = await t.placeOrder(rep.token, storeB, [{ sku_id: f.skuId, qty: 2 }]);
    loadId = await newLoad(a.districtId);
    await t.post(`/loads/${loadId}/orders`, admin.token, { order_ids: [o1.orderId, o2.orderId] });
  });

  it('fills lines in load-sheet order and reports progress', async () => {
    const r = await scan(loadId, f.barcode, 4);
    assert.equal(r.status, 200);
    assert.equal(r.body.scanned, 4);
    assert.equal(r.body.planned, 5);
    assert.equal(r.body.given.reduce((s: number, g: any) => s + g.qty, 0), 1, 'each scan is one unit');
    assert.equal(r.body.box, f.barcode, 'every label of a batch carries the batch barcode (R29a)');
  });

  it('refuses more boxes than planned', async () => {
    assert.equal((await scan(loadId, f.barcode, 1)).status, 200, 'the last planned box');
    const r = await scan(loadId, f.barcode, 1);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /already scanned/);
  });

  it('refuses unknown barcodes and items that are not on the load', async () => {
    assert.equal((await scan(loadId, '99999999')).status, 404);
    const other = await t.stockedItem(5);
    const r = await scan(loadId, other.barcode);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /is not on this load/);
  });

  it('refuses expired batches', async () => {
    const g = await t.stockedItem(5);
    const { storeId, districtId } = await t.makeStore(1, 'KARUR');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: g.skuId, qty: 2 }]);
    const l = await newLoad(districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] });
    await t.sql('UPDATE batch SET expiry_month = $2::date WHERE id = $1', [g.batchId, `${month(-1)}-01`]);
    const r = await scan(l, g.barcode);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /expired/);
  });

  it('accepts any batch of the right item + MRP (R7)', async () => {
    const g = await t.stockedItem(2);
    const second = await t.receive(t.adminToken, g.manufacturerId, [{ item_id: g.itemId, mrp: 150, expiry: month(8), qty: 5 }]);
    const { storeId, districtId } = await t.makeStore(1, 'DINDIGUL');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: g.skuId, qty: 4 }]);
    const l = await newLoad(districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] });
    assert.equal((await scan(l, g.barcode, 2)).status, 200);
    assert.equal((await scan(l, second.body.batches[0].barcode, 2)).status, 200);
  });

  it('every scan of the batch barcode takes one more unit off the shelf, also when two trucks scan at once (R29a)', async () => {
    const g = await t.stockedItem(4);
    const { storeId, districtId } = await t.makeStore(1, 'SIVAGANGAI');
    const o1 = await t.placeOrder(rep.token, storeId, [{ sku_id: g.skuId, qty: 2 }]);
    const o2 = await t.placeOrder(rep.token, storeId, [{ sku_id: g.skuId, qty: 2 }]);
    const l1 = await newLoad(districtId);
    const l2 = await newLoad(districtId);
    await t.post(`/loads/${l1}/orders`, admin.token, { order_ids: [o1.orderId] });
    await t.post(`/loads/${l2}/orders`, admin.token, { order_ids: [o2.orderId] });
    const all = await Promise.all([l1, l2, l1, l2].map((l) => t.post(`/loads/${l}/scan`, wh.token, { barcode: g.barcode })));
    assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200]);
    const units = await t.sql("SELECT count(*)::int AS n FROM box WHERE batch_id = $1 AND status = 'ON_TRUCK'", [g.batchId]);
    assert.equal(units[0].n, 4, 'four different units are on the trucks');
    // Every read counts: a fifth scan finds nothing planned and nothing on the shelf.
    assert.equal((await t.post(`/loads/${l1}/scan`, wh.token, { barcode: g.barcode })).status, 400);
  });

  it('refuses an old per-unit label (e.g. 1000123-07): those units are written off by the Super Admin', async () => {
    const g = await t.stockedItem(2);
    const { storeId, districtId } = await t.makeStore(1, 'THENI');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: g.skuId, qty: 1 }]);
    const l = await newLoad(districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] });
    const [old] = await t.boxCodes(g.barcode);
    const r = await t.post(`/loads/${l}/scan`, wh.token, { barcode: old });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /old label/);
  });

  it('can undo a mis-scan', async () => {
    const d = await detail(loadId);
    const id = d.scans[0].id;
    assert.equal((await t.call('DELETE', `/loads/${loadId}/scans/${id}`, { token: wh.token })).status, 200);
    assert.equal((await detail(loadId)).lines.reduce((s: number, l: any) => s + l.scanned_qty, 0), 4);
    assert.equal((await scan(loadId, f.barcode)).status, 200);
  });
});

describe('closing a load', () => {
  it('is blocked until every line is fully scanned', async () => {
    const f = await t.stockedItem(10);
    const { storeId, districtId } = await t.makeStore(1, 'NAMAKKAL');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 5 }]);
    const l = await newLoad(districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] });
    await scan(l, f.barcode, 3);
    const r = await t.post(`/loads/${l}/close`, admin.token);
    assert.equal(r.status, 400);
    assert.match(r.body.details[0], /3 of 5/);
    assert.equal((await t.post(`/loads/${t.unique('x').length ? 99999 : 0}/close`, admin.token)).status, 404);
  });

  it('creates invoices, takes stock out and releases the reservation (R3, R6)', async () => {
    const f = await t.stockedItem(10);
    const g = await t.stockedItem(10);
    const { storeId, districtId } = await t.makeStore(2, 'THANJAVUR');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 4 }, { sku_id: g.skuId, qty: 2 }]);
    const l = await newLoad(districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] });
    await scan(l, f.barcode, 4);
    await scan(l, g.barcode, 2);
    const r = await t.post(`/loads/${l}/close`, admin.token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.invoices.length, 1);
    const inv = r.body.invoices[0];
    assert.match(inv.invoice_no, new RegExp(`^VA/${currentFy()}/\\d{5}$`));
    assert.equal(inv.total, 4 * 1950 + 2 * 1950);

    const sf = await stock(f.skuId);
    assert.deepEqual([sf.physical_qty, sf.reserved_qty, sf.available_qty], [6, 0, 6]);
    const ledger = (await t.get(`/batches/${f.batchId}/ledger`, t.adminToken)).body.entries.at(-1);
    assert.deepEqual([ledger.reason, ledger.qty_change, ledger.ref_type], ['LOAD_OUT', -4, 'load']);
    const ord = (await t.get(`/orders/${o.orderId}`, t.adminToken)).body;
    assert.equal(ord.status, 'CLOSED');
    assert.equal(ord.invoices[0].invoice_no, inv.invoice_no);

    const v = (await t.get(`/invoices/${inv.id}`, admin.token)).body;
    assert.equal(v.vehicle_no, 'TN29AB1234');
    assert.equal(v.driver_name, 'Murugan');
    assert.equal(v.lines.length, 2);
    assert.deepEqual([v.lines[0].packaging, v.lines[0].pack], ['BOX', '12 JAR'], 'both units are kept on the invoice (rule 18)');
    assert.equal(v.lines.find((x: any) => x.qty === 4).barcodes, f.barcode);
    assert.equal((await detail(l)).status, 'CLOSED');
    assert.equal((await t.get('/integrity', t.adminToken)).body.length, 0);
  });

  it('a split order stays reserved for the next truck and gets a second invoice', async () => {
    const f = await t.stockedItem(10);
    const { storeId, districtId } = await t.makeStore(1, 'VELLORE');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 6 }]);
    const l1 = await newLoad(districtId);
    await t.post(`/loads/${l1}/orders`, admin.token, { order_ids: [o.orderId] });
    await scan(l1, f.barcode, 4);
    await t.put(`/loads/${l1}/lines/${(await detail(l1)).lines[0].id}`, admin.token, { planned_qty: 4 });
    assert.equal((await t.post(`/loads/${l1}/close`, admin.token)).status, 200);
    let s = await stock(f.skuId);
    assert.deepEqual([s.physical_qty, s.reserved_qty], [6, 2]);
    assert.equal((await t.get(`/orders/${o.orderId}`, t.adminToken)).body.status, 'SUBMITTED');

    const l2 = await newLoad(districtId);
    await t.post(`/loads/${l2}/orders`, admin.token, { order_ids: [o.orderId] });
    await scan(l2, f.barcode, 2);
    assert.equal((await t.post(`/loads/${l2}/close`, admin.token)).status, 200);
    s = await stock(f.skuId);
    assert.deepEqual([s.physical_qty, s.reserved_qty], [4, 0]);
    const ord = (await t.get(`/orders/${o.orderId}`, t.adminToken)).body;
    assert.equal(ord.status, 'CLOSED');
    assert.equal(ord.invoices.length, 2);
  });

  it('combines a store’s orders into one invoice, or one per order when asked (R17)', async () => {
    const f = await t.stockedItem(20);
    const a = await t.makeStore(1, 'TIRUPUR');
    const b = await t.makeStore(1, 'TIRUPUR');
    const a1 = await t.placeOrder(rep.token, a.storeId, [{ sku_id: f.skuId, qty: 1 }]);
    const a2 = await t.placeOrder(rep.token, a.storeId, [{ sku_id: f.skuId, qty: 2 }]);
    const b1 = await t.placeOrder(rep.token, b.storeId, [{ sku_id: f.skuId, qty: 3 }]);
    const b2 = await t.placeOrder(rep.token, b.storeId, [{ sku_id: f.skuId, qty: 4 }]);
    const l = await newLoad(a.districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [a1.orderId, a2.orderId, b1.orderId, b2.orderId] });
    await scan(l, f.barcode, 10);
    const r = await t.post(`/loads/${l}/close`, admin.token, { separate: [b.storeId] });
    assert.equal(r.status, 200);
    assert.equal(r.body.invoices.length, 3, 'store A combined (1) + store B separate (2)');
    const nums = r.body.invoices.map((i: any) => Number(i.invoice_no.split('/').at(-1)));
    assert.deepEqual(nums, [nums[0], nums[0] + 1, nums[0] + 2], 'gap-free sequence');
    const totals = r.body.invoices.map((i: any) => i.total).sort((x: number, y: number) => x - y);
    assert.deepEqual(totals, [3 * 2000, 3 * 2000, 4 * 2000]);
  });

  it('cannot be closed twice, and invoices cannot be changed afterwards', async () => {
    const f = await t.stockedItem(5);
    const { storeId, districtId } = await t.makeStore(1, 'PERAMBALUR');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 1 }]);
    const l = await newLoad(districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] });
    await scan(l, f.barcode);
    assert.equal((await t.post(`/loads/${l}/close`, admin.token)).status, 200);
    assert.equal((await t.post(`/loads/${l}/close`, admin.token)).status, 400);
    assert.equal((await scan(l, f.barcode)).status, 400);
    assert.equal((await t.call('PUT', '/invoices/1', { token: t.adminToken, body: {} })).status, 404, 'no edit route exists');
  });

  it('keeps the store details as invoiced even if the store changes later', async () => {
    const f = await t.stockedItem(5);
    const { storeId, districtId } = await t.makeStore(1, 'ARIYALUR');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 1 }]);
    const l = await newLoad(districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] });
    await scan(l, f.barcode);
    const inv = (await t.post(`/loads/${l}/close`, admin.token)).body.invoices[0];
    const before = (await t.get(`/invoices/${inv.id}`, admin.token)).body.store_name;
    await t.sql("UPDATE store SET name = 'RENAMED' WHERE id = $1", [storeId]);
    assert.equal((await t.get(`/invoices/${inv.id}`, admin.token)).body.store_name, before);
  });

  it('cancelling a load discards its scans and keeps the reservations', async () => {
    const f = await t.stockedItem(5);
    const { storeId, districtId } = await t.makeStore(1, 'TENKASI');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 3 }]);
    const l = await newLoad(districtId);
    await t.post(`/loads/${l}/orders`, admin.token, { order_ids: [o.orderId] });
    await scan(l, f.barcode, 2);
    assert.equal((await t.post(`/loads/${l}/cancel`, admin.token)).status, 200);
    const s = await stock(f.skuId);
    assert.deepEqual([s.physical_qty, s.reserved_qty], [5, 3]);
    const l2 = await newLoad(districtId);
    assert.equal((await t.post(`/loads/${l2}/orders`, admin.token, { order_ids: [o.orderId] })).status, 200, 'free to load again');
    assert.equal((await t.get(`/orders/${o.orderId}`, rep.token)).body.can_change, false, 'still counts as having been loaded');
  });

  it('lists invoices for everyone but reps and Receiving Agents', async () => {
    assert.equal((await t.get('/invoices', admin.token)).status, 200);
    assert.ok((await t.get('/invoices', admin.token)).body.length >= 6);
    assert.equal((await t.get('/invoices', rep.token)).status, 403);
    assert.equal((await t.get('/invoices', (await t.makeUser('ADMIN')).token)).status, 200);
  });
});
