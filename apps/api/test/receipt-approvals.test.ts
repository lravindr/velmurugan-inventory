import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { month, startTestApp, today, type TestApp } from './helpers.js';

let t: TestApp;
let wh: Awaited<ReturnType<TestApp['makeUser']>>;
let wh2: Awaited<ReturnType<TestApp['makeUser']>>;
let sales: Awaited<ReturnType<TestApp['makeUser']>>;
let rep: Awaited<ReturnType<TestApp['makeUser']>>;
let del: Awaited<ReturnType<TestApp['makeUser']>>;

before(async () => {
  t = await startTestApp();
  wh = await t.makeUser('RECEIVING');
  wh2 = await t.makeUser('RECEIVING');
  sales = await t.makeUser('ADMIN');
  rep = await t.makeUser('REP');
  del = await t.makeUser('DELIVERY');
});
after(async () => { await t.close(); });

const newItem = (name: string) => ({ name, unit: 'BOX', content: '12 jar', item_group: 'Double Egg' });
const receipt = (manufacturerId: number, lines: any[]) =>
  ({ receipt_date: today(), supplier_invoice_no: 'SUP-1', supplier_invoice_date: today(), manufacturer_id: manufacturerId, vehicle_no: 'tn29ab1234', lines });
const count = async (q: string, p: any[]) => Number((await t.sql(q, p))[0].n);

const stockOf = async (skuId: number) => (await t.get('/stock', t.adminToken)).body.find((s: any) => s.sku_id === skuId);
const rates = { r1: 1500, r2: 1450, r3: 1400 };

describe('goods are labelled at unloading; the Super Admin approves the prices (R11b)', () => {
  it('units are put into stock with the batch barcode at once, but are reserved for nobody until the Super Admin approves', async () => {
    const f = await t.stockedItem(2);   // 2 boxes already approved, rated
    const r = await t.post('/receipts', wh.token, receipt(f.manufacturerId, [{ item_id: f.itemId, mrp: 150, expiry: month(9), qty: 3 }]));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.pending, true);
    assert.ok(r.body.receipt_no, 'the receipt number exists at once');
    const units = (await t.sql('SELECT approved FROM box WHERE batch_id = $1 ORDER BY seq', [r.body.batches[0].id]));
    assert.deepEqual(units.map((x: any) => x.approved), [false, false, false], 'labels (the batch barcode) can be printed while unloading');
    const newBarcode = r.body.batches[0].barcode;
    const s = await stockOf(f.skuId);
    assert.deepEqual([s.physical_qty, s.pending_qty], [2, 3], 'the new boxes are in the warehouse but not available');
    const { manufacturerId: other, itemId: fresh } = await t.makeItem();
    await t.post('/receipts', wh.token, receipt(other, [{ item_id: fresh, mrp: 150, expiry: month(6), qty: 2 }]));
    const onStock = (await t.get(`/stock?manufacturer_id=${other}&in_stock=true`, t.adminToken)).body;
    assert.deepEqual(onStock.map((x: any) => [x.physical_qty, x.pending_qty]), [[0, 2]], 'boxes waiting for approval still show on Stock');

    // A rep can't book them, and they can't be loaded.
    const { storeId } = await t.makeStore();
    assert.equal((await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 3 }])).status, 409, 'only 2 can be reserved');
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 2 }]);
    const load = (await t.post(`/orders/${o.orderId}/delivery-note`, rep.token)).body.id;
    const scan = await t.post(`/loads/${load}/scan`, del.token, { barcode: newBarcode });
    assert.equal(scan.status, 409);
    assert.match(scan.body.error, /waiting for the Super Admin/);

    // The Super Admin sees the current rates (no cost, R19); approving releases the units.
    const listed = (await t.get('/receipt-requests', t.adminToken)).body.find((x: any) => x.id === r.body.request_id);
    assert.equal(Number(listed.payload.lines[0].current.r1), 2000);
    assert.ok(!('cost_per_box' in listed.payload.lines[0]));
    const ok = await t.post(`/receipt-requests/${r.body.request_id}/approve`, t.adminToken, { lines: [{ index: 0, rates: { r1: 2100, r2: 2050, r3: 2000 } }] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const after = await stockOf(f.skuId);
    assert.deepEqual([after.physical_qty, after.pending_qty], [5, 0]);
    assert.deepEqual((await t.sql('SELECT r1 FROM sku WHERE id = $1', [f.skuId])).map((x: any) => Number(x.r1)), [2100], 'future bookings at the new price');
    assert.equal((await t.post(`/receipt-requests/${r.body.request_id}/approve`, t.adminToken, {})).status, 409, 'once');
  });

  it('rates are required when the item + MRP has none yet, and must be R1 ≥ R2 ≥ R3', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const r = (await t.post('/receipts', wh.token, receipt(manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(6), qty: 2 }]))).body;
    const approve = (body: any) => t.post(`/receipt-requests/${r.request_id}/approve`, t.adminToken, body);
    const none = await approve({});
    assert.equal(none.status, 400);
    assert.match(none.body.error, /no rates yet/);
    assert.equal((await approve({ lines: [{ index: 0, rates: { r1: 1, r2: 2, r3: 1 } }] })).status, 400);
    assert.equal((await approve({ lines: [{ index: 0, rates }] })).status, 200);
  });

  it('only a Super Admin approves; there is no reject or withdraw — the goods are already in stock', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const r = (await t.post('/receipts', wh.token, receipt(manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(6), qty: 1 }]))).body;
    for (const u of [sales, wh, rep, del]) assert.equal((await t.post(`/receipt-requests/${r.request_id}/approve`, u.token, {})).status, 403);
    assert.equal((await t.post(`/receipt-requests/${r.request_id}/reject`, t.adminToken, { reason: 'x' })).status, 404);
    assert.equal((await t.post(`/receipt-requests/${r.request_id}/withdraw`, wh.token, {})).status, 404);
  });

  it("no cost is asked or kept (R19), and a Receiving Agent's new item arrives without a group", async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const r = await t.post('/receipts', wh.token, receipt(manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(6), qty: 4, cost_per_box: 99 }]));
    assert.equal(r.status, 200);
    assert.equal((await t.sql('SELECT cost_per_box FROM batch WHERE id = $1', [r.body.batches[0].id]))[0].cost_per_box, null);
    const name = t.unique('UNGROUPED ');
    assert.equal((await t.post('/receipts', wh.token, receipt(manufacturerId, [{ new_item: newItem(name), mrp: 10, expiry: month(6), qty: 1 }]))).status, 200);
    assert.equal((await t.sql('SELECT item_group FROM item WHERE name = $1', [name]))[0].item_group, '', 'created at once, without a group');
  });

  it('a product is packaging + item name + unit + MRP (rule 18a)', async () => {
    const { manufacturerId } = await t.makeItem();
    const name = t.unique('Gulkand ');
    const item = (unit: string, content: string) => ({ name, unit, content, item_group: '' });
    const send = (ni: any, mrp: number) => t.post('/receipts', wh.token, receipt(manufacturerId, [{ new_item: ni, mrp, expiry: month(6), qty: 1 }]));
    assert.equal((await send(item('BOX', '60 PAK'), 50)).status, 200);
    const same = await send(item('box', '60 pak'), 50);
    assert.equal(same.status, 400, 'the exact product exists: pick it');
    assert.match(same.body.error, /already exists/);
    assert.equal((await send(item('BOX', '24 PAK'), 50)).status, 200, 'another unit is another item');
    assert.equal((await send(item('BOX', '60 PAK'), 60)).status, 200, 'a new MRP is a new product of the same item');
    const rows = await t.sql(`SELECT i.content, string_agg(s.mrp::int::text, ',' ORDER BY s.mrp) AS mrps FROM item i JOIN sku s ON s.item_id = i.id
                               WHERE i.name = $1 GROUP BY i.id, i.content ORDER BY i.content`, [name]);
    assert.deepEqual(rows.map((r: any) => [r.content, r.mrps]), [['24 PAK', '50'], ['60 PAK', '50,60']]);
  });

  it("a Super Admin's own receipt also waits on Approvals, the only place rates are set; keeping the current rates is enough", async () => {
    const f = await t.stockedItem(1);
    const r = await t.post('/receipts', t.adminToken, receipt(f.manufacturerId, [{ item_id: f.itemId, mrp: 150, expiry: month(8), qty: 2 }]));
    assert.deepEqual([r.body.pending, r.body.posted], [true, false]);
    assert.deepEqual([(await stockOf(f.skuId)).physical_qty, (await stockOf(f.skuId)).pending_qty], [1, 2]);
    assert.equal((await t.post(`/receipt-requests/${r.body.request_id}/approve`, t.adminToken, {})).status, 200, 'the previous rates are approved as they are');
    assert.deepEqual([(await stockOf(f.skuId)).physical_qty, (await stockOf(f.skuId)).pending_qty], [3, 0]);
    assert.equal(Number((await t.sql('SELECT r1 FROM sku WHERE id = $1', [f.skuId]))[0].r1), 2000);
  });

  it('there is no other way to set rates (no Rate Update)', async () => {
    const f = await t.stockedItem(1);
    assert.equal((await t.put(`/skus/${f.skuId}/rates`, t.adminToken, { r1: 3000, r2: 2900, r3: 2800 })).status, 404);
    assert.equal((await t.get('/rates', t.adminToken)).status, 404);
  });

  it('a Receiving Agent sees only their own receipts; and has no Dashboard', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const r = (await t.post('/receipts', wh.token, receipt(manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(6), qty: 2 }]))).body;
    const pending = async (u: any) => (await t.get('/receipt-requests', u.token)).body.map((x: any) => x.id);
    assert.ok((await pending(wh)).includes(r.request_id));
    assert.ok(!(await pending(wh2)).includes(r.request_id));
    const recent = async (u: any) => (await t.get('/receipts', u.token)).body.map((x: any) => x.id);
    assert.ok((await recent(wh)).includes(r.id));
    assert.ok(!(await recent(wh2)).includes(r.id));
    assert.equal((await t.get(`/receipts/${r.id}`, wh2.token)).status, 404, 'nor its labels');
    assert.equal((await t.get('/alerts', wh.token)).status, 403);
  });

  it('expiry can be this month up to 24 months ahead (R30)', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const at = (offset: number) => t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(offset), qty: 1 }]);
    assert.equal((await at(0)).status, 200);
    assert.equal((await at(24)).status, 200);
    const late = await at(25);
    assert.equal(late.status, 400);
    assert.match(late.body.error, /more than 24 months/);
    assert.equal((await t.post('/receipts', wh.token, receipt(manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(30), qty: 1 }]))).status, 400,
      'caught when the Receiving Agent enters it, not at approval');
  });

  it('the dashboard counts receipts waiting for approval', async () => {
    const d = (await t.get('/alerts', t.adminToken)).body;
    assert.ok(d.receipt_requests_pending >= 1);
  });
});

describe('a truck received in parts (R11e)', () => {
  const truck = async (tok: string, h: any) => (await t.post('/trucks', tok, { receipt_date: today(), supplier_invoice_no: 'SUP-1', supplier_invoice_date: today(), vehicle_no: t.unique('TN29TR'), ...h })).body.id as number;
  const line = (l: any) => ({ expiry: month(6), ...l });

  it('every part is labelled at once on the truck\'s one receipt; the same item + MRP + expiry joins the batch', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const id = await truck(wh.token, { manufacturer_id: manufacturerId });
    const p1 = (await t.post(`/trucks/${id}/parts`, wh.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 10 })] })).body;
    const p2 = (await t.post(`/trucks/${id}/parts`, wh.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 7 }), line({ item_id: itemId, mrp: 175, qty: 3 })] })).body;
    assert.equal(p2.receipt_no, p1.receipt_no, 'one receipt number per truck');
    assert.equal(p2.batches[0].barcode, p1.batches[0].barcode, 'same batch, same barcode');
    assert.deepEqual([p1.batches[0].first_box, p2.batches[0].first_box], [1, 11], 'box numbers continue: 01..10, then 11..17');
    // Approving part 1 releases its 10 boxes only.
    assert.equal((await t.post(`/receipt-requests/${p1.request_id}/approve`, t.adminToken, { lines: [{ index: 0, rates }] })).status, 200);
    const approved = await t.sql('SELECT approved, count(*)::int AS n FROM box WHERE batch_id = $1 GROUP BY approved ORDER BY approved', [p1.batches[0].id]);
    assert.deepEqual(approved.map((x: any) => [x.approved, x.n]), [[false, 7], [true, 10]]);
    const r = (await t.get(`/receipts/${p1.id}`, wh.token)).body;
    assert.deepEqual(r.parts.map((p: any) => p.posted.map((x: any) => x.qty)), [[10], [7, 3]], 'labels per part');
    assert.equal((await t.get('/integrity', t.adminToken)).body.length, 0, 'ledger still matches');
    const done = await t.post(`/trucks/${id}/done`, wh.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 2 })] });
    assert.equal(done.body.done, true, JSON.stringify(done.body));
    assert.equal((await t.post(`/trucks/${id}/parts`, wh.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 1 })] })).status, 409, 'done is done');
  });

  it('a new manufacturer and new item are created by the first part and reused by later parts', async () => {
    const name = t.unique('TRUCK CO ');
    const id = await truck(wh.token, { new_manufacturer: { name } });
    const item = t.unique('TRUCK ITEM ');
    const p1 = await t.post(`/trucks/${id}/parts`, wh.token, { lines: [line({ new_item: newItem(item), mrp: 10, qty: 4 })] });
    const p2 = await t.post(`/trucks/${id}/parts`, wh.token, { lines: [line({ new_item: newItem(item), mrp: 10, qty: 6 })] });
    assert.equal(p1.status, 200, JSON.stringify(p1.body));
    assert.equal(p2.status, 200, JSON.stringify(p2.body));
    assert.equal(await count('SELECT count(*) AS n FROM manufacturer WHERE name = $1', [name]), 1);
    assert.equal(await count('SELECT count(*) AS n FROM item i JOIN manufacturer m ON m.id = i.manufacturer_id WHERE m.name = $1', [name]), 1);
    assert.equal(await count('SELECT sum(received_qty) AS n FROM batch WHERE receipt_id = $1', [p1.body.id]), 10);
  });

  it("only the person who entered the truck adds to it; a Super Admin's own parts wait on Approvals too; an empty truck goes away", async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const id = await truck(wh.token, { manufacturer_id: manufacturerId });
    assert.equal((await t.post(`/trucks/${id}/parts`, wh2.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 1 })] })).status, 404);
    assert.equal((await t.post(`/trucks/${id}/done`, wh.token, {})).body.deleted, true);
    const own = await truck(t.adminToken, { manufacturer_id: manufacturerId });
    const posted = await t.post(`/trucks/${own}/parts`, t.adminToken, { lines: [line({ item_id: itemId, mrp: 150, qty: 2 })] });
    assert.equal(posted.body.pending, true, JSON.stringify(posted.body));
  });

  it('vehicle number + date is the delivery: the same again continues the open truck, never a second one', async () => {
    const { manufacturerId } = await t.makeItem();
    const h = { receipt_date: today(), supplier_invoice_no: 'SUP-1', supplier_invoice_date: today(), vehicle_no: 'TN01ZZ0001', manufacturer_id: manufacturerId };
    const first = (await t.post('/trucks', wh.token, h)).body;
    const again = (await t.post('/trucks', wh.token, { ...h, vehicle_no: 'tn01zz0001' })).body;
    assert.deepEqual([again.id, again.continued], [first.id, true]);
    const other = await t.post('/trucks', wh2.token, h);
    assert.equal(other.status, 409);
    assert.match(other.body.error, /being received by/);
    const { itemId } = await t.makeItem();
    await t.sql('UPDATE truck SET manufacturer_id = (SELECT manufacturer_id FROM item WHERE id = $2) WHERE id = $1', [first.id, itemId]);
    await t.post(`/trucks/${first.id}/parts`, wh.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 1 })] });
    await t.post(`/trucks/${first.id}/done`, wh.token, {});
    const closed = await t.post('/trucks', wh.token, h);
    assert.equal(closed.status, 409);
    assert.match(closed.body.error, /already received and closed/);
  });

  it('the supplier invoice date can be up to the receiving date, never after it', async () => {
    const { manufacturerId } = await t.makeItem();
    const tomorrow = new Date(Date.parse(today()) + 86400000).toISOString().slice(0, 10);
    const h = { receipt_date: today(), supplier_invoice_no: 'SUP-1', supplier_invoice_date: today(), vehicle_no: t.unique('TN29IV'), manufacturer_id: manufacturerId };
    const late = await t.post('/trucks', wh.token, { ...h, supplier_invoice_no: 'S1', supplier_invoice_date: tomorrow });
    assert.equal(late.status, 400);
    assert.match(late.body.error, /can't be after the receiving date/);
    assert.equal((await t.post('/trucks', wh.token, { ...h, supplier_invoice_no: 'S1', supplier_invoice_date: today() })).status, 200);
  });
});
