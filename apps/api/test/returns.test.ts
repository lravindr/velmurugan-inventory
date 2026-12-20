import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { currentFy, startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
let rep: Awaited<ReturnType<TestApp['makeUser']>>;
let wh: Awaited<ReturnType<TestApp['makeUser']>>;
let admin: Awaited<ReturnType<TestApp['makeUser']>>;   // the Receiving Agent records returns too (R16)
let del: Awaited<ReturnType<TestApp['makeUser']>>;

before(async () => {
  t = await startTestApp();
  rep = await t.makeUser('REP');
  wh = await t.makeUser('RECEIVING');
  admin = wh;   // the same Receiving Agent records and receives (they see only their own returns)
  del = await t.makeUser('DELIVERY');
});
after(async () => { await t.close(); });

const stock = async (skuId: number) => (await t.get('/stock', t.adminToken)).body.find((s: any) => s.sku_id === skuId);

/** Order → truck → invoice for `qty` boxes of a fresh item; returns the invoice detail and the item. */
async function invoiced(qty = 6) {
  const f = await t.stockedItem(20);
  const { storeId, districtId } = await t.makeStore(2, 'SALEM');
  const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty }]);
  const load = (await t.post('/loads', del.token, { district_id: districtId, vehicle_no: 'tn29ab1234', driver_name: 'Murugan' })).body.id;
  await t.post(`/loads/${load}/orders`, del.token, { order_ids: [o.orderId] });
  await t.scanBoxes(load, del.token, f.barcode, qty);
  const inv = (await t.post(`/loads/${load}/close`, del.token)).body.invoices[0];
  const v = (await t.get(`/invoices/${inv.id}`, admin.token)).body;
  return { f, v, line: v.lines[0] };
}
const ret = (invoiceId: number, scans: string[], noLabel: { invoice_line_id: number; qty: number }[] = [], token = wh.token) =>
  t.post('/returns', token, { invoice_id: invoiceId, scans, no_label: noLabel });
const times = (code: string, n: number) => Array.from({ length: n }, () => code);
const units = async (batchId: number, status: string) =>
  Number((await t.sql('SELECT count(*)::int AS n FROM box WHERE batch_id = $1 AND status = $2', [batchId, status]))[0].n);

describe('a return, in one step (R16): returned goods are bad and written off; a return invoice is paid in cash', () => {
  it('scanned units are written off and a numbered return invoice is created at the invoice rate', async () => {
    const { f, v } = await invoiced(6);
    const before = await stock(f.skuId);
    const r = await ret(v.id, times(f.barcode, 2));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.return_no, new RegExp(`^VA/RET/${currentFy()}/\\d{5}$`));
    assert.equal(r.body.total, 2 * 1950);
    assert.deepEqual(await stock(f.skuId), before, 'bad goods never come back into stock');
    assert.equal(await units(f.batchId, 'WRITTEN_OFF'), 2);
    const doc = (await t.get(`/credit-notes/${r.body.id}`, t.adminToken)).body;
    assert.deepEqual([doc.status, doc.cn_no, doc.lines[0].received_qty, Number(doc.total)], ['RECEIVED', r.body.return_no, 2, 3900]);
    assert.equal((await t.get(`/invoices/${v.id}`, t.adminToken)).body.lines[0].returned_qty, 2);
    assert.equal((await t.get('/integrity', t.adminToken)).body.length, 0);
  });

  it('units whose label is missing are counted by item', async () => {
    const { f, v, line } = await invoiced(4);
    const r = await ret(v.id, [f.barcode], [{ invoice_line_id: line.id, qty: 2 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.total, 3 * 1950);
  });

  it('never more than invoiced minus already returned', async () => {
    const { f, v, line } = await invoiced(3);
    assert.equal((await ret(v.id, times(f.barcode, 2))).status, 200);
    const again = await ret(v.id, times(f.barcode, 2));
    assert.equal(again.status, 400);
    assert.match(again.body.error, /no more units/);
    assert.equal((await ret(v.id, [], [{ invoice_line_id: line.id, qty: 2 }])).status, 400);
    assert.equal((await ret(v.id, [], [{ invoice_line_id: line.id, qty: 1 }])).status, 200, 'the last one');
    assert.equal((await ret(v.id, [])).status, 400, 'at least one unit');
  });

  it('only items and batches of that invoice; old labels and unknown codes are refused', async () => {
    const one = await invoiced(2);
    const two = await invoiced(2);
    const other = await ret(one.v.id, [two.f.barcode]);
    assert.equal(other.status, 400);
    assert.match(other.body.error, /not an item on this invoice/);
    const [old] = await t.boxCodes(one.f.barcode, 'OUT');
    const oldLabel = await ret(one.v.id, [old]);
    assert.equal(oldLabel.status, 409);
    assert.match(oldLabel.body.error, /old label/);
    assert.equal((await ret(one.v.id, ['99999999'])).status, 400);
    assert.equal(await units(one.f.batchId, 'WRITTEN_OFF'), 0, 'a refused return changes nothing');
  });

  it('the Receiving Agent takes returns and gets that Return invoice to print; only the Admin and Super Admin see the list (to pay)', async () => {
    const { f, v } = await invoiced(2);
    for (const kind of ['ADMIN', 'DELIVERY', 'REP'] as const) {
      const u = await t.makeUser(kind);
      assert.equal((await ret(v.id, [f.barcode], [], u.token)).status, 403, kind);
    }
    const id = (await ret(v.id, [f.barcode])).body.id;
    assert.equal((await t.get('/credit-notes', wh.token)).status, 403, 'no list for the agent');
    assert.equal((await t.get(`/credit-notes/${id}`, wh.token)).status, 200, 'but the one just taken, to print');
    await t.sql("UPDATE credit_note SET cn_date = cn_date - 1 WHERE id = $1", [id]);
    assert.equal((await t.get(`/credit-notes/${id}`, wh.token)).status, 404, 'only on the day');
    const otherAgent = await t.makeUser('RECEIVING');
    assert.equal((await t.get(`/credit-notes/${id}`, otherAgent.token)).status, 404);
    const admin = await t.makeUser('ADMIN');
    assert.ok((await t.get('/credit-notes', admin.token)).body.some((c: any) => c.id === id));
    assert.equal((await t.get(`/credit-notes/${id}`, admin.token)).status, 200);
    assert.ok((await t.get('/credit-notes', t.adminToken)).body.some((c: any) => c.id === id));
    for (const kind of ['DELIVERY', 'REP'] as const) assert.equal((await t.get('/credit-notes', (await t.makeUser(kind)).token)).status, 403, kind);
  });
});

describe('archived stores (R41a)', () => {
  it('once archived, the store is in no view: stores, orders, invoices, returns or reports', async () => {
    const { f, v } = await invoiced(3);
    const id = (await ret(v.id, [f.barcode])).body.id;
    const storeId = (await t.sql('SELECT store_id FROM invoice WHERE id = $1', [v.id]))[0].store_id;
    const [st] = await t.sql('SELECT name FROM store WHERE id = $1', [storeId]);
    assert.equal((await t.post(`/stores/${storeId}/archive`, t.adminToken, { reason: 'CLOSED' })).status, 200);

    const tok = t.adminToken;
    assert.ok(!(await t.get('/stores', tok)).body.some((s: any) => s.id === storeId));
    assert.equal((await t.get(`/orders?store_id=${storeId}`, tok)).body.length, 0);
    assert.ok(!(await t.get('/invoices', tok)).body.some((x: any) => x.id === v.id));
    assert.equal((await t.get(`/invoices/${v.id}`, tok)).status, 404);
    assert.ok(!(await t.get('/credit-notes', tok)).body.some((c: any) => c.id === id));
    assert.equal((await t.get(`/credit-notes/${id}`, tok)).status, 404);
    for (const r of ['invoice-register', 'credit-note-register', 'sales', 'rep-commission']) {
      const rows = (await t.get(`/reports/${r}?group_by=store`, tok)).body.rows;
      assert.ok(!JSON.stringify(rows).includes(st.name) && !JSON.stringify(rows).includes(v.invoice_no), r);
    }
  });
});
