import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { currentFy, startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
let rep: Awaited<ReturnType<TestApp['makeUser']>>;
let wh: Awaited<ReturnType<TestApp['makeUser']>>;
let admin: Awaited<ReturnType<TestApp['makeUser']>>;

before(async () => {
  t = await startTestApp();
  rep = await t.makeUser('REP');
  wh = await t.makeUser('WAREHOUSE');
  admin = await t.makeUser('SALES_ADMIN');
});
after(async () => { await t.close(); });

const stock = async (skuId: number) => (await t.get('/stock', t.adminToken)).body.find((s: any) => s.sku_id === skuId);

/** Order → truck → invoice for `qty` boxes of a fresh item; returns the invoice detail and the item. */
async function invoiced(qty = 6) {
  const f = await t.stockedItem(20);
  const { storeId, districtId } = await t.makeStore(2, 'SALEM');
  const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty }]);
  const load = (await t.post('/loads', admin.token, { district_id: districtId, vehicle_no: 'tn29ab1234', driver_name: 'Murugan' })).body.id;
  await t.post(`/loads/${load}/orders`, admin.token, { order_ids: [o.orderId] });
  await t.post(`/loads/${load}/scan`, wh.token, { barcode: f.barcode, qty });
  const inv = (await t.post(`/loads/${load}/close`, admin.token)).body.invoices[0];
  const v = (await t.get(`/invoices/${inv.id}`, admin.token)).body;
  return { f, v, line: v.lines[0] };
}
const record = (invoiceId: number, lines: { invoice_line_id: number; qty: number }[], token = admin.token) =>
  t.post('/credit-notes', token, { invoice_id: invoiceId, lines });
const receive = (cnId: number, entries: any[], token = wh.token) => t.post(`/credit-notes/${cnId}/receive`, token, { entries });
const lineOf = async (cnId: number) => (await t.get(`/credit-notes/${cnId}`, admin.token)).body.lines[0];

describe('recording a return (Sales Admin)', () => {
  it('records against an invoice without moving stock or using a number yet', async () => {
    const { f, v, line } = await invoiced(6);
    const before = await stock(f.skuId);
    const r = await record(v.id, [{ invoice_line_id: line.id, qty: 2 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const cn = (await t.get(`/credit-notes/${r.body.id}`, wh.token)).body;
    assert.deepEqual([cn.status, cn.cn_no, cn.lines[0].qty, cn.lines[0].rate], ['RECORDED', null, 2, 1950]);
    assert.deepEqual(await stock(f.skuId), before);
    const after = (await t.get(`/invoices/${v.id}`, admin.token)).body;
    assert.equal(after.lines[0].returned_qty, 2);
    assert.equal(after.credit_notes.length, 1);
  });

  it('never returns more than invoiced minus already returned', async () => {
    const { v, line } = await invoiced(5);
    assert.equal((await record(v.id, [{ invoice_line_id: line.id, qty: 3 }])).status, 200);
    const r = await record(v.id, [{ invoice_line_id: line.id, qty: 3 }]);
    assert.equal(r.status, 400);
    assert.match(r.body.error, /only 2 box\(es\) can still be returned/);
    assert.equal((await record(v.id, [{ invoice_line_id: 999999, qty: 1 }])).status, 400);
  });

  it('only admins record; warehouse can receive but not record or cancel; reps neither', async () => {
    const { v, line } = await invoiced(2);
    assert.equal((await record(v.id, [{ invoice_line_id: line.id, qty: 1 }], wh.token)).status, 403);
    assert.equal((await record(v.id, [{ invoice_line_id: line.id, qty: 1 }], rep.token)).status, 403);
    const id = (await record(v.id, [{ invoice_line_id: line.id, qty: 1 }])).body.id;
    assert.equal((await t.post(`/credit-notes/${id}/cancel`, wh.token)).status, 403);
    assert.equal((await t.get('/credit-notes', rep.token)).status, 403);
    assert.equal((await t.get('/credit-notes', wh.token)).status, 200);
  });

  it('a cancelled return frees the boxes to be returned again', async () => {
    const { v, line } = await invoiced(2);
    const id = (await record(v.id, [{ invoice_line_id: line.id, qty: 2 }])).body.id;
    assert.equal((await t.post(`/credit-notes/${id}/cancel`, admin.token)).status, 200);
    assert.equal((await t.post(`/credit-notes/${id}/cancel`, admin.token)).status, 409);
    assert.equal((await receive(id, [{ return_line_id: 1, condition: 'GOOD', qty: 1 }])).status, 409);
    assert.equal((await record(v.id, [{ invoice_line_id: line.id, qty: 2 }])).status, 200);
  });
});

describe('receiving a return (Warehouse)', () => {
  it('good boxes go back into their batch; the credit note is numbered and credited at the invoice rate', async () => {
    const { f, v, line } = await invoiced(6);
    const id = (await record(v.id, [{ invoice_line_id: line.id, qty: 3 }])).body.id;
    const rl = await lineOf(id);
    const before = await stock(f.skuId);
    const r = await receive(id, [{ return_line_id: rl.id, barcode: f.barcode, condition: 'GOOD', qty: 3 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.cn_no, new RegExp(`^VA/CN/${currentFy()}/\\d{5}$`));
    assert.equal(r.body.total, 3 * 1950);
    assert.equal((await stock(f.skuId)).physical_qty, before.physical_qty + 3);
    const ledger = (await t.get(`/batches/${f.batchId}/ledger`, t.adminToken)).body.entries.at(-1);
    assert.deepEqual([ledger.reason, ledger.qty_change, ledger.ref_type], ['RETURN_GOOD', 3, 'credit_note']);
    const cn = (await t.get(`/credit-notes/${id}`, admin.token)).body;
    assert.deepEqual([cn.status, cn.lines[0].received_qty, cn.total, cn.fy], ['RECEIVED', 3, 5850, currentFy()]);
    assert.equal((await receive(id, [{ return_line_id: rl.id, barcode: f.barcode, condition: 'GOOD', qty: 1 }])).status, 409);
    assert.equal((await t.get('/integrity', t.adminToken)).body.length, 0);
  });

  it('damaged boxes and boxes without a barcode go to pending inspection, not sellable stock', async () => {
    const { f, v, line } = await invoiced(6);
    const id = (await record(v.id, [{ invoice_line_id: line.id, qty: 4 }])).body.id;
    const rl = await lineOf(id);
    const before = await stock(f.skuId);
    const r = await receive(id, [
      { return_line_id: rl.id, barcode: f.barcode, condition: 'INSPECTION', qty: 2 },
      { return_line_id: rl.id, condition: 'INSPECTION', qty: 1 },
    ]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const s = await stock(f.skuId);
    assert.equal(s.physical_qty, before.physical_qty, 'nothing back to sellable');
    assert.equal(s.inspection_qty, before.inspection_qty + 3);
    const queue = (await t.get('/inspection', t.adminToken)).body.filter((x: any) => x.source_ref === id);
    assert.deepEqual(queue.map((x: any) => [x.source, x.qty]).sort(), [['RETURN', 2], ['RETURN_UNKNOWN_BARCODE', 1]]);
    // Only what arrived is credited: 3 of the 4 recorded boxes.
    assert.equal(r.body.total, 3 * 1950);
    assert.equal((await t.get('/integrity', t.adminToken)).body.length, 0);
  });

  it('a box from an expired batch cannot go back as good stock', async () => {
    const { f, v, line } = await invoiced(2);
    const id = (await record(v.id, [{ invoice_line_id: line.id, qty: 1 }])).body.id;
    await t.sql("UPDATE batch SET expiry_month = date_trunc('month', now() - interval '2 months')::date WHERE id = $1", [f.batchId]);
    const r = await receive(id, [{ return_line_id: (await lineOf(id)).id, barcode: f.barcode, condition: 'GOOD', qty: 1 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.moved_to_inspection, [f.barcode]);
    const [rr] = await t.sql('SELECT condition FROM return_receipt rr JOIN return_line rl ON rl.id = rr.return_line_id WHERE rl.credit_note_id = $1', [id]);
    assert.equal(rr.condition, 'INSPECTION');
  });

  it('refuses unknown barcodes, other items, good boxes without a barcode and more boxes than recorded', async () => {
    const { f, v, line } = await invoiced(4);
    const other = await t.stockedItem(5);
    const id = (await record(v.id, [{ invoice_line_id: line.id, qty: 2 }])).body.id;
    const rl = (await lineOf(id)).id;
    const cases: [any, RegExp][] = [
      [{ return_line_id: rl, barcode: '999999999', condition: 'GOOD', qty: 1 }, /Unknown barcode/],
      [{ return_line_id: rl, barcode: other.barcode, condition: 'GOOD', qty: 1 }, /different item or MRP/],
      [{ return_line_id: rl, condition: 'GOOD', qty: 1 }, /without a barcode go to inspection/],
      [{ return_line_id: rl, barcode: f.barcode, condition: 'GOOD', qty: 3 }, /only 2 box\(es\) were recorded/],
    ];
    for (const [entry, msg] of cases) {
      const r = await receive(id, [entry]);
      assert.equal(r.status, 400, JSON.stringify(entry));
      assert.match(r.body.error, msg);
    }
    const [cn] = await t.sql('SELECT status, cn_no FROM credit_note WHERE id = $1', [id]);
    assert.deepEqual(cn, { status: 'RECORDED', cn_no: null }, 'a refused receipt changes nothing');
  });

  it('a later return against the same invoice can use what an earlier one did not receive', async () => {
    const { f, v, line } = await invoiced(4);
    const id = (await record(v.id, [{ invoice_line_id: line.id, qty: 4 }])).body.id;
    await receive(id, [{ return_line_id: (await lineOf(id)).id, barcode: f.barcode, condition: 'GOOD', qty: 1 }]);
    assert.equal((await t.get(`/invoices/${v.id}`, admin.token)).body.lines[0].returned_qty, 1);
    assert.equal((await record(v.id, [{ invoice_line_id: line.id, qty: 3 }])).status, 200);
  });

  it('logs recording and receiving, and lists returns waiting on the dashboard', async () => {
    const { v, line } = await invoiced(2);
    const id = (await record(v.id, [{ invoice_line_id: line.id, qty: 1 }])).body.id;
    assert.ok((await t.get('/alerts', wh.token)).body.returns_to_receive >= 1);
    const listed = (await t.get('/credit-notes?status=RECORDED', wh.token)).body;
    assert.ok(listed.some((c: any) => c.id === id && c.boxes === 1));
    const log = await t.sql("SELECT action FROM audit_log WHERE entity = 'credit_note' AND entity_id = $1", [String(id)]);
    assert.deepEqual(log.map((a: any) => a.action), ['RECORD_RETURN']);
  });
});
