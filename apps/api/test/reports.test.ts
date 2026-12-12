import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
let rep: Awaited<ReturnType<TestApp['makeUser']>>;
let rep2: Awaited<ReturnType<TestApp['makeUser']>>;
let wh: Awaited<ReturnType<TestApp['makeUser']>>;
let admin: Awaited<ReturnType<TestApp['makeUser']>>;
let del: Awaited<ReturnType<TestApp['makeUser']>>;
let f: Awaited<ReturnType<TestApp['stockedItem']>>;
let invoiceNo: string;

/** One full cycle: rep2 orders 6 boxes at R2 (1950) from a FAR store, it's invoiced, 2 come back good. */
before(async () => {
  t = await startTestApp();
  rep = await t.makeUser('REP');
  rep2 = await t.makeUser('REP');
  wh = await t.makeUser('RECEIVING');
  admin = await t.makeUser('ADMIN');
  del = await t.makeUser('DELIVERY');
  f = await t.stockedItem(20);
  await t.sql('UPDATE batch SET cost_per_box = 1500 WHERE id = $1', [f.batchId]);
  const { storeId, districtId } = await t.makeStore(2, 'SALEM');
  await t.sql("UPDATE store SET distance = 'FAR' WHERE id = $1", [storeId]);
  const o = await t.placeOrder(rep2.token, storeId, [{ sku_id: f.skuId, qty: 6 }]);
  const load = (await t.post('/loads', del.token, { district_id: districtId, vehicle_no: 'tn29ab1234', driver_name: 'Murugan' })).body.id;
  await t.post(`/loads/${load}/orders`, del.token, { order_ids: [o.orderId] });
  await t.scanBoxes(load, del.token, f.barcode, 6);
  const inv = (await t.post(`/loads/${load}/close`, del.token)).body.invoices[0];
  invoiceNo = inv.invoice_no;
  const v = (await t.get(`/invoices/${inv.id}`, del.token)).body;
  const cn = (await t.post('/credit-notes', wh.token, { invoice_id: v.id, lines: [{ invoice_line_id: v.lines[0].id, qty: 2 }] })).body.id;
  const rl = (await t.get(`/credit-notes/${cn}`, wh.token)).body.lines[0].id;
  await t.post(`/credit-notes/${cn}/receive`, wh.token, { entries: await t.boxEntries([{ return_line_id: rl, barcode: f.barcode, condition: 'GOOD', qty: 2 }]) });
});
after(async () => { await t.close(); });

const ids = async (token: string) => (await t.get('/reports', token)).body.map((r: any) => r.id).sort();
const run = (id: string, token = t.adminToken, query = '') => t.get(`/reports/${id}${query}`, token);

describe('reports', () => {
  it('commission volume: per rep and item, ordered, invoiced, returned and net, for the Super Admin only', async () => {
    const rows = (await run('rep-commission', t.adminToken, `?rep_id=${rep2.id}`)).body.rows;
    assert.equal(rows.length, 1);
    const r = rows[0];
    assert.deepEqual([r.ordered, r.invoiced, r.invoiced_value, r.returned, r.returned_value, r.net_boxes, r.net_value],
      [6, 6, 11700, 2, 3900, 4, 7800]);
    assert.equal((await run('rep-commission', t.adminToken, `?rep_id=${rep.id}`)).body.rows.length, 0);
    assert.equal((await run('rep-commission', t.adminToken, '?from=2020-01-01&to=2020-12-31')).body.rows.length, 0, 'outside the period');
    for (const u of [admin, wh, del, rep2]) assert.equal((await run('rep-commission', u.token)).status, 403);
  });

  it('every report runs for a Super Admin and returns columns and rows', async () => {
    const all = await ids(t.adminToken);
    assert.equal(all.length, 18);
    for (const id of all) {
      for (const query of ['', '?group_by=item', '?group_by=month', '?from=2020-01-01&to=2099-12-31&q=x']) {
        const r = await run(id, t.adminToken, query);
        assert.equal(r.status, 200, `${id}${query}: ${JSON.stringify(r.body)}`);
        assert.ok(Array.isArray(r.body.columns) && Array.isArray(r.body.rows), id);
      }
    }
  });

  it('reports are for Admins and Super Admins only (R38)', async () => {
    for (const u of [wh, rep, del]) {
      assert.equal((await t.get('/reports', u.token)).status, 403);
      assert.equal((await run('stock-summary', u.token)).status, 403);
      assert.equal((await run('rep-orders-by-month', u.token)).status, 403);
    }
    const sa = await ids(admin.token);
    assert.ok(sa.includes('sales') && sa.includes('stock-value') && sa.includes('margin') && sa.includes('stock-summary') && !sa.includes('loads'));
    assert.ok(!sa.includes('rep-commission'), 'commission is for the Super Admin only');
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

  it('admins see every rep or pick one', async () => {
    const theirs = (await run('rep-items-near-far', admin.token, `?rep_id=${rep2.id}`)).body.rows;
    assert.deepEqual([theirs[0].near_qty, theirs[0].far_qty, theirs[0].far_value], [0, 6, 11700]);
    assert.equal((await run('rep-orders-by-month', admin.token, `?rep_id=${rep2.id}`)).body.rows[0].boxes, 6);
    assert.equal((await t.get('/reports/reps', rep.token)).status, 403);
  });

  it('stock ledger names the receipt, load and credit note behind each movement', async () => {
    const rows = (await run('stock-ledger', admin.token, `?q=${f.barcode}`)).body.rows;
    assert.deepEqual(rows.map((r: any) => r.reason), ['RECEIPT', 'LOAD_OUT', 'RETURN_GOOD', 'RETURN_GOOD'], 'one row per returned box');
    assert.match(rows[1].ref, /LOAD/);
    assert.match(rows[2].ref, /CN/);
  });
});
