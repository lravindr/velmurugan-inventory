import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { month, startTestApp, today, type TestApp } from './helpers.js';

let t: TestApp;
let wh: Awaited<ReturnType<TestApp['makeUser']>>;
let wh2: Awaited<ReturnType<TestApp['makeUser']>>;
let sales: Awaited<ReturnType<TestApp['makeUser']>>;

before(async () => {
  t = await startTestApp();
  wh = await t.makeUser('RECEIVING');
  wh2 = await t.makeUser('RECEIVING');
  sales = await t.makeUser('ADMIN');
});
after(async () => { await t.close(); });

const newItem = (name: string) => ({ name, unit: 'BOX', content: '12 jar', item_group: 'Double Egg' });
const receipt = (manufacturerId: number, lines: any[]) =>
  ({ receipt_date: today(), manufacturer_id: manufacturerId, vehicle_no: 'tn29ab1234', lines: lines.map((l) => ({ cost_per_box: 100, ...l })) });
const count = async (q: string, p: any[]) => Number((await t.sql(q, p))[0].n);

describe('every receipt waits for a Super Admin (R11b)', () => {
  it("a Receiving Agent's receipt of known items waits too, and cost is required on every line", async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const noCost = await t.post('/receipts', wh.token, receipt(manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(6), qty: 4, cost_per_box: undefined }]));
    assert.equal(noCost.status, 400);
    assert.match(noCost.body.error, /cost per box/);
    const r = await t.post('/receipts', wh.token, receipt(manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(6), qty: 4, cost_per_box: 1234 }]));
    assert.equal(r.body.pending, true);
    assert.equal(await count('SELECT count(*) AS n FROM receipt WHERE manufacturer_id = $1', [manufacturerId]), 0, 'no stock until approved');
    const seen = async (tok: string) => (await t.get('/receipt-requests', tok)).body.find((x: any) => x.id === r.body.request_id).payload.lines[0];
    assert.equal((await seen(wh.token)).cost_per_box, 1234, 'the receiver sees the cost they typed');
    assert.ok(!(await t.get('/receipt-requests', wh2.token)).body.some((x: any) => x.id === r.body.request_id), "another Receiving Agent doesn't see it at all");
    const sa = await seen(t.adminToken);
    assert.equal(sa.cost_per_box, 1234);
    assert.ok('current' in sa, 'the Super Admin sees the current rates and last cost');

    // Approving can set the item + MRP's rates at the same time.
    const ok = await t.post(`/receipt-requests/${r.body.request_id}/approve`, t.adminToken, { lines: [{ index: 0, rates: { r1: 1500, r2: 1450, r3: 1400 } }] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.batches[0].needs_rates, false);
    const [sku] = await t.sql('SELECT r1, r2, r3 FROM sku WHERE id = $1', [ok.body.batches[0].sku_id]);
    assert.deepEqual([sku.r1, sku.r2, sku.r3].map(Number), [1500, 1450, 1400]);
    const [batch] = await t.sql('SELECT cost_per_box FROM batch WHERE id = $1', [ok.body.batches[0].id]);
    assert.equal(Number(batch.cost_per_box), 1234);
    const bad = await t.post('/receipts', wh.token, receipt(manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(6), qty: 1 }]));
    assert.equal((await t.post(`/receipt-requests/${bad.body.request_id}/approve`, t.adminToken, { lines: [{ index: 0, rates: { r1: 1, r2: 2, r3: 1 } }] })).status, 400, 'R1 >= R2 >= R3');
  });

  it("a Receiving Agent can't group a new item; it arrives without a group (R11d)", async () => {
    const { manufacturerId } = await t.makeItem();
    const name = t.unique('UNGROUPED ');
    const id = (await t.post('/receipts', wh.token, receipt(manufacturerId, [{ new_item: newItem(name), mrp: 10, expiry: month(6), qty: 1 }]))).body.request_id;
    assert.equal((await t.post(`/receipt-requests/${id}/approve`, t.adminToken, {})).status, 200);
    assert.equal((await t.sql('SELECT item_group FROM item WHERE name = $1', [name]))[0].item_group, '');
  });

  it('a warehouse receipt with a new item waits, whole, and creates nothing yet', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const name = t.unique('NEW EGG ');
    const r = await t.post('/receipts', wh.token, receipt(manufacturerId, [
      { item_id: itemId, mrp: 150, expiry: month(6), qty: 4 },
      { new_item: newItem(name), mrp: 10, expiry: month(6), qty: 7 },
    ]));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.pending, true);
    assert.equal(await count('SELECT count(*) AS n FROM item WHERE name = $1', [name]), 0);
    assert.equal(await count('SELECT count(*) AS n FROM receipt WHERE manufacturer_id = $1', [manufacturerId]), 0, 'even the known line waits');

    const list = (await t.get('/receipt-requests', wh.token)).body;
    const mine = list.find((x: any) => x.id === r.body.request_id);
    assert.equal(mine.payload.lines[1].new_item.content, '12 JAR');
    assert.ok(mine.payload.lines[0].item.name, 'known lines carry the item name for the approver');
  });

  it('mistakes are caught when entering, not when approving', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const existing = (await t.sql('SELECT name FROM item WHERE id = $1', [itemId]))[0].name;
    const dup = await t.post('/receipts', wh.token, receipt(manufacturerId, [{ new_item: newItem(existing.toLowerCase()), mrp: 10, expiry: month(6), qty: 1 }]));
    assert.equal(dup.status, 400);
    assert.match(dup.body.error, /already exists/);
    const past = await t.post('/receipts', wh.token, receipt(manufacturerId, [{ new_item: newItem('X'), mrp: 10, expiry: month(-1), qty: 1 }]));
    assert.equal(past.status, 400);
    const noName = await t.post('/receipts', wh.token, receipt(manufacturerId, [{ new_item: { name: '' }, mrp: 10, expiry: month(6), qty: 1 }]));
    assert.equal(noName.status, 400);
    const both = await t.post('/receipts', wh.token, receipt(manufacturerId, [{ item_id: itemId, new_item: newItem('X'), mrp: 10, expiry: month(6), qty: 1 }]));
    assert.equal(both.status, 400);
    assert.equal(await count("SELECT count(*) AS n FROM receipt_request WHERE manufacturer_id = $1", [manufacturerId]), 0);
  });

  it('only a Super Admin approves; approval creates the item and posts the receipt in the receiver\'s name', async () => {
    const { manufacturerId } = await t.makeItem();
    const name = t.unique('NEW EGG ');
    const id = (await t.post('/receipts', wh.token, receipt(manufacturerId, [
      { new_item: newItem(name), mrp: 10, expiry: month(6), qty: 3 },
      { new_item: newItem(name), mrp: 12, expiry: month(6), qty: 2 },
    ]))).body.request_id;
    assert.equal((await t.post(`/receipt-requests/${id}/approve`, sales.token, {})).status, 403);
    assert.equal((await t.post(`/receipt-requests/${id}/approve`, wh.token, {})).status, 403);

    const ok = await t.post(`/receipt-requests/${id}/approve`, t.adminToken, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.batches.length, 2);
    const items = await t.sql('SELECT id, item_group FROM item WHERE name = $1', [name]);
    assert.equal(items.length, 1, 'two lines with the same new name share one item');
    assert.equal(items[0].item_group, '', "the Receiving Agent's group is dropped: grouping is the Admins' job");
    const rc = (await t.sql('SELECT created_by FROM receipt WHERE id = $1', [ok.body.id]))[0];
    assert.equal(rc.created_by, wh.id);
    assert.equal(await count('SELECT coalesce(sum(qty_change), 0) AS n FROM stock_ledger l JOIN batch b ON b.id = l.batch_id WHERE b.receipt_id = $1', [ok.body.id]), 5);

    const again = await t.post(`/receipt-requests/${id}/approve`, t.adminToken, {});
    assert.equal(again.status, 409);
    const decided = (await t.get('/receipt-requests?status=DECIDED', wh.token)).body.find((x: any) => x.id === id);
    assert.equal(decided.receipt_no, ok.body.receipt_no);
  });

  it('the approver can correct a new item, or point it at an existing item instead', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const id = (await t.post('/receipts', wh.token, receipt(manufacturerId, [
      { new_item: newItem('TYPO EGG'), mrp: 10, expiry: month(6), qty: 1 },
      { new_item: newItem('SAME AS OLD'), mrp: 10, expiry: month(6), qty: 1 },
    ]))).body.request_id;
    const fixed = t.unique('FIXED EGG ');
    const ok = await t.post(`/receipt-requests/${id}/approve`, t.adminToken, { lines: [
      { index: 0, new_item: { ...newItem(fixed), item_group: 'Egg Puff' } },
      { index: 1, item_id: itemId },
    ] });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await t.sql('SELECT item_group FROM item WHERE name = $1', [fixed]))[0].item_group, 'Egg Puff');
    assert.equal(await count("SELECT count(*) AS n FROM item WHERE name IN ('TYPO EGG', 'SAME AS OLD') AND manufacturer_id = $1", [manufacturerId]), 0);
    const skuItems = await t.sql('SELECT s.item_id FROM batch b JOIN sku s ON s.id = b.sku_id WHERE b.receipt_id = $1 ORDER BY b.id', [ok.body.id]);
    assert.equal(skuItems[1].item_id, itemId);
  });

  it('reject needs a reason; withdraw only by the person who entered it', async () => {
    const { manufacturerId } = await t.makeItem();
    const a = (await t.post('/receipts', wh.token, receipt(manufacturerId, [{ new_item: newItem('A'), mrp: 10, expiry: month(6), qty: 1 }]))).body.request_id;
    assert.equal((await t.post(`/receipt-requests/${a}/reject`, t.adminToken, { reason: ' ' })).status, 400);
    assert.equal((await t.post(`/receipt-requests/${a}/reject`, t.adminToken, { reason: 'Wrong company' })).status, 200);
    assert.equal((await t.post(`/receipt-requests/${a}/approve`, t.adminToken, {})).status, 409);

    const b = (await t.post('/receipts', wh.token, receipt(manufacturerId, [{ new_item: newItem('B'), mrp: 10, expiry: month(6), qty: 1 }]))).body.request_id;
    assert.equal((await t.post(`/receipt-requests/${b}/withdraw`, wh2.token, {})).status, 403);
    assert.equal((await t.post(`/receipt-requests/${b}/withdraw`, wh.token, {})).status, 200);
    assert.equal(await count('SELECT count(*) AS n FROM receipt WHERE manufacturer_id = $1', [manufacturerId]), 0);
  });

  it("a Super Admin's own receipt with a new item posts at once", async () => {
    const { manufacturerId } = await t.makeItem();
    const name = t.unique('ADMIN EGG ');
    const r = await t.post('/receipts', t.adminToken, receipt(manufacturerId, [{ new_item: newItem(name), mrp: 10, expiry: month(6), qty: 2 }]));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.receipt_no);
    assert.equal(r.body.batches[0].needs_rates, true);
    assert.equal(await count('SELECT count(*) AS n FROM item WHERE name = $1', [name]), 1);
  });

  it('a new manufacturer is also added on Receive, waits for approval, and can be mapped to an existing one', async () => {
    const mfr = t.unique('NEW CO ');
    const body = { receipt_date: today(), new_manufacturer: { name: mfr.toLowerCase() }, vehicle_no: 'tn29ab1234',
      lines: [{ new_item: newItem('FIRST ITEM'), mrp: 10, expiry: month(6), qty: 2, cost_per_box: 100 }] };
    // With a new company every line is a new item; an existing item can't belong to it.
    const { itemId } = await t.makeItem();
    assert.equal((await t.post('/receipts', wh.token, { ...body, lines: [{ item_id: itemId, mrp: 10, expiry: month(6), qty: 1, cost_per_box: 100 }] })).status, 400);

    const id = (await t.post('/receipts', wh.token, body)).body.request_id;
    assert.ok(id);
    assert.equal(await count('SELECT count(*) AS n FROM manufacturer WHERE name = $1', [mfr]), 0);
    const listed = (await t.get('/receipt-requests', t.adminToken)).body.find((x: any) => x.id === id);
    assert.deepEqual([listed.manufacturer, listed.new_manufacturer], [mfr, true]);

    const ok = await t.post(`/receipt-requests/${id}/approve`, t.adminToken, {});
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const [m] = await t.sql('SELECT id FROM manufacturer WHERE name = $1', [mfr]);
    assert.equal((await t.sql("SELECT manufacturer_id FROM item WHERE name = 'FIRST ITEM' AND manufacturer_id = $1", [m.id])).length, 1);

    // Typed a company we already have: refused when entered…
    const again = await t.post('/receipts', wh.token, { ...body, lines: [{ new_item: newItem('SECOND'), mrp: 10, expiry: month(6), qty: 1, cost_per_box: 100 }] });
    assert.equal(again.status, 400);
    assert.match(again.body.error, /already exists/);
    // …and a Super Admin can point a slightly different spelling at the existing one.
    const id2 = (await t.post('/receipts', wh.token, { ...body, new_manufacturer: { name: mfr + 'S' },
      lines: [{ new_item: newItem('SECOND'), mrp: 10, expiry: month(6), qty: 1, cost_per_box: 100 }] })).body.request_id;
    assert.equal((await t.post(`/receipt-requests/${id2}/approve`, t.adminToken, { manufacturer_id: m.id })).status, 200);
    assert.equal(await count('SELECT count(*) AS n FROM manufacturer WHERE name = $1', [mfr + 'S']), 0);
    assert.equal(await count("SELECT count(*) AS n FROM item WHERE name = 'SECOND' AND manufacturer_id = $1", [m.id]), 1);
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

  it('a Receiving Agent sees only their own receipts, waiting or posted; and has no Dashboard', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const id = (await t.post('/receipts', wh.token, receipt(manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(6), qty: 2 }]))).body.request_id;
    const pending = async (u: any) => (await t.get('/receipt-requests', u.token)).body.map((r: any) => r.id);
    assert.ok((await pending(wh)).includes(id));
    assert.ok(!(await pending(wh2)).includes(id), "another Receiving Agent doesn't see it");
    const posted = (await t.post(`/receipt-requests/${id}/approve`, t.adminToken, {})).body;
    const recent = async (u: any) => (await t.get('/receipts', u.token)).body.map((r: any) => r.id);
    assert.ok((await recent(wh)).includes(posted.id));
    assert.ok(!(await recent(wh2)).includes(posted.id));
    assert.equal((await t.get(`/receipts/${posted.id}`, wh2.token)).status, 404, 'nor its labels');
    assert.equal((await t.get(`/receipts/${posted.id}`, wh.token)).status, 200);
    assert.ok((await t.get('/receipts', t.adminToken)).body.some((r: any) => r.id === posted.id), 'the Super Admin sees everyone\'s');
    assert.equal((await t.get('/alerts', wh.token)).status, 403);
  });

  it('the dashboard counts receipts waiting for approval', async () => {
    const d = (await t.get('/alerts', t.adminToken)).body;
    assert.ok(d.receipt_requests_pending >= 1);
  });
});

describe('a truck received in parts (R11e)', () => {
  // Each truck its own vehicle: vehicle + date is one delivery.
  const truck = async (tok: string, h: any) => (await t.post('/trucks', tok, { receipt_date: today(), vehicle_no: t.unique('TN29TR'), ...h })).body.id as number;
  const line = (l: any) => ({ cost_per_box: 100, expiry: month(6), ...l });

  it('parts are approved one by one under one receipt number; the same item + MRP + expiry + cost joins the batch', async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const id = await truck(wh.token, { manufacturer_id: manufacturerId });
    const p1 = await t.post(`/trucks/${id}/parts`, wh.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 10 })] });
    assert.equal(p1.body.pending, true, JSON.stringify(p1.body));
    // The customer's 10 boxes are approved while the rest is still being unloaded.
    const a1 = (await t.post(`/receipt-requests/${p1.body.request_id}/approve`, t.adminToken, {})).body;
    assert.ok(a1.receipt_no);
    const p2 = await t.post(`/trucks/${id}/parts`, wh.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 7 }), line({ item_id: itemId, mrp: 175, qty: 3 })] });
    const a2 = (await t.post(`/receipt-requests/${p2.body.request_id}/approve`, t.adminToken, {})).body;
    assert.equal(a2.receipt_no, a1.receipt_no, 'one receipt number per truck');
    assert.equal(a2.batches[0].barcode, a1.batches[0].barcode, 'same batch, same barcode');
    assert.deepEqual(a2.batches.map((b: any) => [b.joined, b.qty]), [[true, 7], [false, 3]]);
    const [b] = await t.sql('SELECT received_qty, sellable_qty FROM batch WHERE id = $1', [a1.batches[0].id]);
    assert.deepEqual([b.received_qty, b.sellable_qty], [17, 17]);
    // One label code per box (R29a): numbering continues on the same batch — 01..10, then 11..17.
    const codes = (await t.sql('SELECT code FROM box WHERE batch_id = $1 ORDER BY seq', [a1.batches[0].id])).map((r: any) => r.code);
    assert.equal(codes.length, 17);
    assert.deepEqual([codes[0], codes[9], codes[10], codes[16]], ['01', '10', '11', '17'].map((n) => `${a1.batches[0].barcode}-${n}`));
    assert.deepEqual([a1.batches[0].first_box, a2.batches[0].first_box], [1, 11]);
    // Labels for the second part print just its boxes.
    const r = (await t.get(`/receipts/${a1.id}`, wh.token)).body;
    assert.deepEqual(r.parts.map((p: any) => p.posted.map((x: any) => x.qty)), [[10], [7, 3]]);
    assert.equal((await t.get('/integrity', t.adminToken)).body.length, 0, 'ledger still matches');

    const open = (await t.get('/trucks', wh.token)).body.find((x: any) => x.id === id);
    assert.deepEqual(open.parts.map((p: any) => p.status), ['APPROVED', 'APPROVED']);
    const done = await t.post(`/trucks/${id}/done`, wh.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 2 })] });
    assert.equal(done.body.done, true, JSON.stringify(done.body));
    assert.equal(done.body.last_part.pending, true, 'unsent lines go as a last part');
    assert.equal((await t.post(`/trucks/${id}/parts`, wh.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 1 })] })).status, 409, 'done is done');
    assert.ok(!(await t.get('/trucks', wh.token)).body.some((x: any) => x.id === id));
  });

  it('a new manufacturer and new item on the first part are reused by later parts', async () => {
    const name = t.unique('TRUCK CO ');
    const id = await truck(wh.token, { new_manufacturer: { name } });
    const item = t.unique('TRUCK ITEM ');
    const p1 = (await t.post(`/trucks/${id}/parts`, wh.token, { lines: [line({ new_item: newItem(item), mrp: 10, qty: 4 })] })).body;
    const p2 = (await t.post(`/trucks/${id}/parts`, wh.token, { lines: [line({ new_item: newItem(item), mrp: 10, qty: 6 })] })).body;
    assert.equal((await t.post(`/receipt-requests/${p1.request_id}/approve`, t.adminToken, {})).status, 200);
    const a2 = await t.post(`/receipt-requests/${p2.request_id}/approve`, t.adminToken, {});
    assert.equal(a2.status, 200, JSON.stringify(a2.body));
    assert.equal(await count('SELECT count(*) AS n FROM manufacturer WHERE name = $1', [name]), 1);
    assert.equal(await count("SELECT count(*) AS n FROM item i JOIN manufacturer m ON m.id = i.manufacturer_id WHERE m.name = $1", [name]), 1);
    assert.equal(await count('SELECT sum(received_qty) AS n FROM batch WHERE receipt_id = $1', [a2.body.id]), 10);
  });

  it("only the person who entered the truck adds to it; a Super Admin's own parts post at once; an empty truck just goes away", async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const id = await truck(wh.token, { manufacturer_id: manufacturerId });
    assert.equal((await t.post(`/trucks/${id}/parts`, wh2.token, { lines: [line({ item_id: itemId, mrp: 150, qty: 1 })] })).status, 404);
    assert.ok(!(await t.get('/trucks', wh2.token)).body.some((x: any) => x.id === id));
    assert.equal((await t.post(`/trucks/${id}/done`, wh.token, {})).body.deleted, true);

    const own = await truck(t.adminToken, { manufacturer_id: manufacturerId });
    const posted = await t.post(`/trucks/${own}/parts`, t.adminToken, { lines: [line({ item_id: itemId, mrp: 150, qty: 2 })] });
    assert.equal(posted.body.posted, true, JSON.stringify(posted.body));
    assert.ok(posted.body.receipt_no);
    assert.equal((await t.post('/trucks', wh.token, { receipt_date: today(), vehicle_no: 'X', manufacturer_id: manufacturerId, new_manufacturer: { name: 'Y' } })).status, 400);
  });

  it('vehicle number + date is the delivery: the same again continues the open truck, never a second one', async () => {
    const { manufacturerId } = await t.makeItem();
    const h = { receipt_date: today(), vehicle_no: 'TN01ZZ0001', manufacturer_id: manufacturerId };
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
});
