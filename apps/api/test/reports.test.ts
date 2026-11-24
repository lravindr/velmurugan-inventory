import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
let rep: Awaited<ReturnType<TestApp['makeUser']>>;
let rep2: Awaited<ReturnType<TestApp['makeUser']>>;
let wh: Awaited<ReturnType<TestApp['makeUser']>>;
let admin: Awaited<ReturnType<TestApp['makeUser']>>;
let f: Awaited<ReturnType<TestApp['stockedItem']>>;
let invoiceNo: string;

/** One full cycle: rep2 orders 6 boxes at R2 (1950) from a FAR store, it's invoiced, 2 come back good. */
before(async () => {
  t = await startTestApp();
  rep = await t.makeUser('REP');
  rep2 = await t.makeUser('REP');
  wh = await t.makeUser('WAREHOUSE');
  admin = await t.makeUser('SALES_ADMIN');
  f = await t.stockedItem(20);
  await t.sql('UPDATE batch SET cost_per_box = 1500 WHERE id = $1', [f.batchId]);
  const { storeId, districtId } = await t.makeStore(2, 'SALEM');
  await t.sql("UPDATE store SET distance = 'FAR' WHERE id = $1", [storeId]);
  const o = await t.placeOrder(rep2.token, storeId, [{ sku_id: f.skuId, qty: 6 }]);
  const load = (await t.post('/loads', admin.token, { district_id: districtId, vehicle_no: 'tn29ab1234', driver_name: 'Murugan' })).body.id;
  await t.post(`/loads/${load}/orders`, admin.token, { order_ids: [o.orderId] });
  await t.post(`/loads/${load}/scan`, wh.token, { barcode: f.barcode, qty: 6 });
  const inv = (await t.post(`/loads/${load}/close`, admin.token)).body.invoices[0];
  invoiceNo = inv.invoice_no;
  const v = (await t.get(`/invoices/${inv.id}`, admin.token)).body;
  const cn = (await t.post('/credit-notes', admin.token, { invoice_id: v.id, lines: [{ invoice_line_id: v.lines[0].id, qty: 2 }] })).body.id;
  const rl = (await t.get(`/credit-notes/${cn}`, admin.token)).body.lines[0].id;
  await t.post(`/credit-notes/${cn}/receive`, wh.token, { entries: [{ return_line_id: rl, barcode: f.barcode, condition: 'GOOD', qty: 2 }] });
});
after(async () => { await t.close(); });

const ids = async (token: string) => (await t.get('/reports', token)).body.map((r: any) => r.id).sort();
const run = (id: string, token = t.adminToken, query = '') => t.get(`/reports/${id}${query}`, token);

describe('reports', () => {
  it('every report runs for a Super Admin and returns columns and rows', async () => {
    const all = await ids(t.adminToken);
    assert.equal(all.length, 17);
    for (const id of all) {
      for (const query of ['', '?group_by=item', '?group_by=month', '?from=2020-01-01&to=2099-12-31&q=x']) {
        const r = await run(id, t.adminToken, query);
        assert.equal(r.status, 200, `${id}${query}: ${JSON.stringify(r.body)}`);
        assert.ok(Array.isArray(r.body.columns) && Array.isArray(r.body.rows), id);
      }
    }
  });

  it('follows the role table: warehouse gets stock reports, reps only their own order reports, cost needs cost.view', async () => {
    assert.deepEqual(await ids(wh.token), ['batch-stock', 'expired', 'low-stock', 'near-expiry', 'stock-ledger', 'stock-summary']);
    assert.deepEqual(await ids(rep.token), ['rep-items-near-far', 'rep-orders-by-month']);
    const sa = await ids(admin.token);
    assert.ok(sa.includes('sales') && sa.includes('stock-value') && sa.includes('margin') && sa.includes('loads'));
    assert.equal((await run('sales', wh.token)).status, 403);
    assert.equal((await run('stock-summary', rep.token)).status, 403);
    assert.equal((await run('nope')).status, 404);
  });

  it('sales are net of returns, at invoice rates', async () => {
    const byStore = (await run('sales', admin.token, '?group_by=item')).body.rows.find((r: any) => r.item === f.barcode || r.mrp === 150);
    assert.deepEqual([byStore.boxes, byStore.sales, byStore.returned_boxes, byStore.returns, byStore.net], [6, 11700, 2, 3900, 7800]);
    const reg = (await run('invoice-register', admin.token)).body.rows.find((r: any) => r.invoice_no === invoiceNo);
    assert.deepEqual([reg.total, reg.returned, reg.net], [11700, 3900, 7800]);
    assert.equal((await run('credit-note-register', admin.token)).body.rows[0].total, 3900);
  });

  it('margin uses the cost of the batch each box came from', async () => {
    const m = (await run('margin', admin.token)).body.rows[0];
    assert.deepEqual([m.boxes, m.sales, m.cost, m.margin, m.margin_pct], [6, 11700, 9000, 2700, 23.1]);
  });

  it('reps see only their own figures; admins see everyone or pick a rep', async () => {
    assert.equal((await run('rep-orders-by-month', rep.token)).body.rows.length, 0, 'rep has no orders of their own');
    assert.equal((await run('rep-orders-by-month', rep.token, `?rep_id=${rep2.id}`)).body.rows.length, 0, 'rep_id is ignored for reps');
    const mine = (await run('rep-items-near-far', rep2.token)).body.rows;
    assert.deepEqual([mine[0].near_qty, mine[0].far_qty, mine[0].far_value], [0, 6, 11700]);
    assert.equal((await run('rep-orders-by-month', admin.token, `?rep_id=${rep2.id}`)).body.rows[0].boxes, 6);
    assert.equal((await t.get('/reports/reps', rep.token)).status, 403);
  });

  it('stock ledger names the receipt, load and credit note behind each movement', async () => {
    const rows = (await run('stock-ledger', wh.token, `?q=${f.barcode}`)).body.rows;
    assert.deepEqual(rows.map((r: any) => r.reason), ['RECEIPT', 'LOAD_OUT', 'RETURN_GOOD']);
    assert.match(rows[1].ref, /LOAD/);
    assert.match(rows[2].ref, /CN/);
  });
});
