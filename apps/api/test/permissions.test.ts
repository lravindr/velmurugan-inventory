import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { month, startTestApp, today, type TestApp } from './helpers.js';

// The persona table in docs/business-rules.md (R10), checked against the server (not just the UI).
let t: TestApp;
let admin: Awaited<ReturnType<TestApp['makeUser']>>;
let receiving: Awaited<ReturnType<TestApp['makeUser']>>;
let delivery: Awaited<ReturnType<TestApp['makeUser']>>;
let rep: Awaited<ReturnType<TestApp['makeUser']>>;
let fixture: Awaited<ReturnType<TestApp['stockedItem']>>;
let areaId: number;

before(async () => {
  t = await startTestApp();
  admin = await t.makeUser('ADMIN');
  receiving = await t.makeUser('RECEIVING');
  delivery = await t.makeUser('DELIVERY');
  rep = await t.makeUser('REP');
  fixture = await t.stockedItem(10);
  const d = await t.post('/districts', t.adminToken, { name: 'Dharmapuri' });
  areaId = (await t.post('/areas', t.adminToken, { district_id: d.body.id, name: 'Kadathur' })).body.id;
});
after(async () => { await t.close(); });

const store = () => ({ name: 'Perm Store', area_id: areaId, rate_tier: 1, distance: 'NEAR' });
const caps = async (tok: string) => (await t.get('/auth/me', tok)).body.caps.sort();
const BASE = ['dashboard.view', 'items.view', 'stock.view', 'stores.view'];

describe('persona capabilities reported to the apps (one persona per user)', () => {
  it('Admin: everyone\'s orders, stores, price proposals, grouping, invoices, reports', async () => {
    assert.deepEqual(await caps(admin.token), [...BASE, 'cost.view', 'invoices.view', 'items.group', 'orders.all', 'orders.create', 'orders.manage',
      'rates.propose', 'rates.view', 'reports.stock', 'reports.view', 'stores.manage'].sort());
  });
  it('Receiving Agent: receives stock, handles returns end to end', async () => {
    assert.deepEqual(await caps(receiving.token), ['items.view', 'returns.receive', 'returns.record', 'stock.receive'].sort());
    assert.equal((await t.get('/stock', receiving.token)).status, 403, 'no Stock screen');
    assert.equal((await t.get('/receipts', receiving.token)).status, 200, 'but their receipts and labels');
    assert.equal((await t.get('/stores', receiving.token)).status, 403, 'no Stores screen');
    // No Invoices screen, but they can look an invoice up to record a return.
    assert.equal((await t.get('/invoices?q=x', receiving.token)).status, 200);
  });
  it('Delivery Agent: plans, loads and closes trucks', async () => {
    assert.deepEqual(await caps(delivery.token), ['dispatch.plan', 'dispatch.scan', 'invoices.view', 'items.view'].sort());
    for (const path of ['/alerts', '/stock', '/stores']) assert.equal((await t.get(path, delivery.token)).status, 403, `no ${path}`);
  });
  it('Sales Rep: takes orders; no Dashboard', async () => {
    assert.deepEqual(await caps(rep.token), ['items.view', 'orders.create', 'stock.view', 'stores.add', 'stores.view'].sort());
    assert.equal((await t.get('/alerts', rep.token)).status, 403);
  });
});

describe('Super Admin only', () => {
  const cases: [string, (tok: string) => Promise<{ status: number }>][] = [
    ['list users', (tok) => t.get('/users', tok)],
    ['create users', (tok) => t.post('/users', tok, { full_name: 'X', username: 'x1', password: 'secret12', role: 'ADMIN' })],
    ['change settings', (tok) => t.put('/settings', tok, { company_name: 'HACKED' })],
    ['set rates', (tok) => t.put(`/skus/${fixture.skuId}/rates`, tok, { r1: 1, r2: 1, r3: 1 })],
    ['approve rate changes', (tok) => t.post('/rate-requests/1/approve', tok, {})],
    ['reject rate changes', (tok) => t.post('/rate-requests/1/reject', tok, { reason: 'no' })],
    ['create manufacturers', (tok) => t.post('/manufacturers', tok, { name: 'NOPE' })],
    ['create items', (tok) => t.post('/items', tok, { manufacturer_id: fixture.manufacturerId, name: 'Nope' })],
    ['edit or deactivate items', (tok) => t.put(`/items/${fixture.itemId}`, tok, { name: 'Nope', active: false })],
    ['retire manufacturers', (tok) => t.put(`/manufacturers/${fixture.manufacturerId}`, tok, { active: false })],
    ['approve receipts', (tok) => t.post('/receipt-requests/1/approve', tok, {})],
    ['reject receipts', (tok) => t.post('/receipt-requests/1/reject', tok, { reason: 'no' })],
    ['see near expiry', (tok) => t.get('/near-expiry', tok)],
    ['write off expired stock', (tok) => t.post(`/expired/${fixture.batchId}/write-off`, tok)],
    ['run the integrity check', (tok) => t.get('/integrity', tok)],
    ['see the commission report', (tok) => t.get('/reports/rep-commission', tok)],
  ];
  for (const [what, run] of cases) {
    it(`no other persona can ${what}`, async () => {
      for (const [who, u] of [['admin', admin], ['receiving', receiving], ['delivery', delivery], ['rep', rep]] as const) {
        assert.equal((await run(u.token)).status, 403, who);
      }
    });
  }

  it('nothing above changed anything', async () => {
    const [s] = await t.sql('SELECT r1 FROM sku WHERE id = $1', [fixture.skuId]);
    assert.equal(s.r1, 2000);
    const [b] = await t.sql('SELECT sellable_qty FROM batch WHERE id = $1', [fixture.batchId]);
    assert.equal(b.sellable_qty, 10);
    const [c] = await t.sql("SELECT value FROM setting WHERE key = 'company_name'");
    assert.notEqual(c.value, 'HACKED');
  });
});

describe('Admin', () => {
  it('manages districts, areas and stores; the agents cannot (reps only add stores)', async () => {
    assert.equal((await t.post('/stores', admin.token, store())).status, 200);
    assert.equal((await t.post('/districts', admin.token, { name: 'Salem' })).status, 200);
    for (const u of [receiving, delivery, rep]) {
      if (u === rep) continue;   // reps add stores, areas and districts (R41)
      assert.equal((await t.post('/stores', u.token, store())).status, 403);
      assert.equal((await t.post('/districts', u.token, { name: 'Erode' })).status, 403);
    }
  });

  it('sees rates and cost; the agents and reps see neither', async () => {
    assert.equal((await t.get('/rates', admin.token)).status, 200);
    const asAdmin = await t.get(`/stock/skus/${fixture.skuId}`, admin.token);
    assert.equal(Number(asAdmin.body.batches[0].cost_per_box), 100);
    for (const u of [receiving, delivery]) assert.equal((await t.get(`/stock/skus/${fixture.skuId}`, u.token)).status, 403, 'no stock screens at all');
    for (const u of [receiving, delivery, rep]) {
      assert.equal((await t.get('/rates', u.token)).status, 403);
      if (u === rep) assert.equal((await t.get(`/stock/skus/${fixture.skuId}`, u.token)).body.batches[0].cost_per_box, null);
      const items = await t.get(`/items?manufacturer_id=${fixture.manufacturerId}`, u.token);
      assert.equal(items.body[0].skus[0].r1, null, 'rates hidden in the item list');
      assert.ok(!('stock_value' in (await t.get('/alerts', u.token)).body));
    }
    assert.ok('stock_value' in (await t.get('/alerts', admin.token)).body);
  });

  it("doesn't receive stock, plan trucks or handle returns", async () => {
    const r = await t.post('/receipts', admin.token, {
      receipt_date: today(), manufacturer_id: fixture.manufacturerId, vehicle_no: 'X',
      lines: [{ item_id: fixture.itemId, mrp: 150, expiry: month(6), qty: 1, cost_per_box: 1 }],
    });
    assert.equal(r.status, 403);
    assert.equal((await t.get('/dispatch/overview', admin.token)).status, 403);
    assert.equal((await t.get('/credit-notes', admin.token)).status, 403);
  });

  it('sets batch cost; the agents cannot', async () => {
    assert.equal((await t.put(`/batches/${fixture.batchId}/cost`, receiving.token, { cost_per_box: 1 })).status, 403);
    assert.equal((await t.put(`/batches/${fixture.batchId}/cost`, admin.token, { cost_per_box: 1500 })).status, 200);
  });
});

describe('Receiving Agent', () => {
  it('receives stock with its cost, and it waits for a Super Admin', async () => {
    const r = await t.post('/receipts', receiving.token, {
      receipt_date: today(), manufacturer_id: fixture.manufacturerId, vehicle_no: 'TN01',
      lines: [{ item_id: fixture.itemId, mrp: 150, expiry: month(6), qty: 5, cost_per_box: 999 }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.pending, true);
  });

  it("can't plan or load trucks, or take orders", async () => {
    assert.equal((await t.get('/dispatch/overview', receiving.token)).status, 403);
    assert.equal((await t.get('/orders', receiving.token)).status, 403);
  });

  it('cannot read the activity log', async () => {
    assert.deepEqual((await t.get('/audit', receiving.token)).body, []);
  });
});

describe('Delivery Agent', () => {
  it("can't receive stock, handle returns or take orders", async () => {
    const r = await t.post('/receipts', delivery.token, {
      receipt_date: today(), manufacturer_id: fixture.manufacturerId, vehicle_no: 'TN01',
      lines: [{ item_id: fixture.itemId, mrp: 150, expiry: month(6), qty: 5, cost_per_box: 1 }],
    });
    assert.equal(r.status, 403);
    assert.equal((await t.get('/credit-notes', delivery.token)).status, 403);
    assert.equal((await t.get('/orders', delivery.token)).status, 403);
    assert.equal((await t.get('/dispatch/overview', delivery.token)).status, 200);
  });
});
