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
  const { storeId } = await t.makeStore(2, 'SALEM');
  const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty }]);
  const inv = (await t.deliver(rep.token, del.token, o.orderId, { [f.barcode]: qty })).invoice;
  const v = (await t.get(`/invoices/${inv.id}`, t.adminToken)).body;
  return { f, v, line: v.lines[0] };
}
/** A return of `qty` units of the invoice's first line (or of several lines). */
const ret = (invoiceId: number, lines: { invoice_line_id: number; qty: number }[], token = wh.token) =>
  t.post('/returns', token, { invoice_id: invoiceId, lines });
const units = async (batchId: number, status: string) =>
  Number((await t.sql('SELECT count(*)::int AS n FROM box WHERE batch_id = $1 AND status = $2', [batchId, status]))[0].n);

describe('a return, in one step (R16): returned goods are bad, typed in (never scanned); a return invoice is paid in cash', () => {
  it('the typed quantity makes a numbered return invoice at the invoice rate; stock does not change', async () => {
    const { f, v, line } = await invoiced(6);
    const before = await stock(f.skuId);
    const out = await units(f.batchId, 'OUT');
    const r = await ret(v.id, [{ invoice_line_id: line.id, qty: 2 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.return_no, new RegExp(`^VA/RET/${currentFy()}/\\d{5}$`));
    assert.equal(r.body.total, 2 * 1950);
    assert.deepEqual(await stock(f.skuId), before, 'bad goods never come back into stock');
    assert.equal(await units(f.batchId, 'OUT'), out, 'no unit labels are touched');
    const doc = (await t.get(`/credit-notes/${r.body.id}`, t.adminToken)).body;
    assert.deepEqual([doc.status, doc.cn_no, doc.lines[0].received_qty, Number(doc.total)], ['RECEIVED', r.body.return_no, 2, 3900]);
    assert.equal((await t.get(`/invoices/${v.id}`, t.adminToken)).body.lines[0].returned_qty, 2);
    assert.equal((await t.get('/integrity', t.adminToken)).body.length, 0);
  });

  it('never more than invoiced minus already returned, and at least one unit', async () => {
    const { v, line } = await invoiced(3);
    assert.equal((await ret(v.id, [{ invoice_line_id: line.id, qty: 2 }])).status, 200);
    const again = await ret(v.id, [{ invoice_line_id: line.id, qty: 2 }]);
    assert.equal(again.status, 400);
    assert.match(again.body.error, /only 1 more unit/);
    assert.equal((await ret(v.id, [{ invoice_line_id: line.id, qty: 1 }, { invoice_line_id: line.id, qty: 1 }])).status, 400, 'the same item twice adds up');
    assert.equal((await ret(v.id, [{ invoice_line_id: line.id, qty: 1 }])).status, 200, 'the last one');
    assert.equal((await ret(v.id, [])).status, 400, 'at least one unit');
    assert.equal((await ret(v.id, [{ invoice_line_id: line.id, qty: 0 }])).status, 400);
  });

  it('only items of that invoice, and scans are no longer accepted', async () => {
    const one = await invoiced(2);
    const two = await invoiced(2);
    const other = await ret(one.v.id, [{ invoice_line_id: two.line.id, qty: 1 }]);
    assert.equal(other.status, 400);
    assert.match(other.body.error, /not on this invoice/);
    assert.equal((await t.post('/returns', wh.token, { invoice_id: one.v.id, scans: [one.f.barcode] })).status, 400);
  });

  it('the Receiving Agent takes returns and gets that Return invoice to print; only the Admin and Super Admin see the list (to pay)', async () => {
    const { v, line } = await invoiced(2);
    const one = [{ invoice_line_id: line.id, qty: 1 }];
    for (const kind of ['ADMIN', 'DELIVERY', 'REP'] as const) {
      const u = await t.makeUser(kind);
      assert.equal((await ret(v.id, one, u.token)).status, 403, kind);
    }
    const id = (await ret(v.id, one)).body.id;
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
    const { v, line } = await invoiced(3);
    const id = (await ret(v.id, [{ invoice_line_id: line.id, qty: 1 }])).body.id;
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
