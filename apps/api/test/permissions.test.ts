import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { month, startTestApp, today, type TestApp } from './helpers.js';

// The role table in docs/business-rules.md, checked against the server (not just the UI).
let t: TestApp;
let salesAdmin: Awaited<ReturnType<TestApp['makeUser']>>;
let warehouse: Awaited<ReturnType<TestApp['makeUser']>>;
let fixture: Awaited<ReturnType<TestApp['stockedItem']>>;
let areaId: number;

before(async () => {
  t = await startTestApp();
  salesAdmin = await t.makeUser('SALES_ADMIN');
  warehouse = await t.makeUser('WAREHOUSE');
  fixture = await t.stockedItem(10);
  const d = await t.post('/districts', t.adminToken, { name: 'Dharmapuri' });
  areaId = (await t.post('/areas', t.adminToken, { district_id: d.body.id, name: 'Kadathur' })).body.id;
  await t.sql("INSERT INTO inspection_item (sku_id, qty, source) VALUES ($1, 1, 'RETURN_UNKNOWN_BARCODE')", [fixture.skuId]);
});
after(async () => { await t.close(); });

const store = () => ({ name: 'Perm Store', area_id: areaId, rate_tier: 1, distance: 'NEAR' });

describe('role capabilities reported to the apps', () => {
  it('Sales Admin', async () => {
    const caps = (await t.get('/auth/me', salesAdmin.token)).body.caps.sort();
    assert.deepEqual(caps, ['cost.view', 'dispatch.plan', 'dispatch.scan', 'invoices.view', 'items.view', 'orders.create',
      'orders.manage', 'rates.propose', 'rates.view', 'reports.stock', 'returns.receive', 'returns.record', 'stock.view', 'stores.manage', 'stores.view']);
  });
  it('Warehouse employee', async () => {
    const caps = (await t.get('/auth/me', warehouse.token)).body.caps.sort();
    assert.deepEqual(caps, ['dispatch.scan', 'items.view', 'reports.stock', 'returns.receive', 'stock.receive', 'stock.view', 'stores.view']);
  });
  it('Sales Rep', async () => {
    const rep = await t.makeUser('REP');
    const caps = (await t.get('/auth/me', rep.token)).body.caps.sort();
    assert.deepEqual(caps, ['items.view', 'orders.create', 'stock.view', 'stores.view']);
  });
});

describe('Super Admin only', () => {
  const cases: [string, (tok: string) => Promise<{ status: number }>][] = [
    ['list users', (tok) => t.get('/users', tok)],
    ['create users', (tok) => t.post('/users', tok, { full_name: 'X', username: 'x1', password: 'secret12', role: 'SALES_ADMIN' })],
    ['change settings', (tok) => t.put('/settings', tok, { company_name: 'HACKED' })],
    ['set rates', (tok) => t.put(`/skus/${fixture.skuId}/rates`, tok, { r1: 1, r2: 1, r3: 1 })],
    ['approve rate changes', (tok) => t.post('/rate-requests/1/approve', tok, {})],
    ['reject rate changes', (tok) => t.post('/rate-requests/1/reject', tok, { reason: 'no' })],
    ['create manufacturers', (tok) => t.post('/manufacturers', tok, { name: 'NOPE' })],
    ['create items', (tok) => t.post('/items', tok, { manufacturer_id: fixture.manufacturerId, name: 'Nope', item_group: 'Nope' })],
    ['create MRPs', (tok) => t.post('/skus', tok, { item_id: fixture.itemId, mrp: 999 })],
    ['adjust stock', (tok) => t.post('/adjustments', tok, { batch_id: fixture.batchId, qty_change: -1, reason: 'DAMAGED' })],
    ['write off expired stock', (tok) => t.post(`/expired/${fixture.batchId}/write-off`, tok)],
    ['restore inspection items', (tok) => t.post('/inspection/1/restore', tok, { batch_id: fixture.batchId })],
    ['write off inspection items', (tok) => t.post('/inspection/1/write-off', tok)],
    ['import CSV', (tok) => t.csv('/import/stores', tok, 'district,area,name,address,place,pin,mobile,gstin,rate_tier,distance\nA,B,C,,,,,,1,NEAR\n')],
    ['run the integrity check', (tok) => t.get('/integrity', tok)],
  ];
  for (const [what, run] of cases) {
    it(`Sales Admin and Warehouse cannot ${what}`, async () => {
      assert.equal((await run(salesAdmin.token)).status, 403, 'sales admin');
      assert.equal((await run(warehouse.token)).status, 403, 'warehouse');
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

describe('Sales Admin', () => {
  it('can manage districts, areas and stores; Warehouse cannot', async () => {
    assert.equal((await t.post('/stores', salesAdmin.token, store())).status, 200);
    assert.equal((await t.post('/districts', salesAdmin.token, { name: 'Salem' })).status, 200);
    assert.equal((await t.post('/stores', warehouse.token, store())).status, 403);
    assert.equal((await t.post('/districts', warehouse.token, { name: 'Erode' })).status, 403);
  });

  it('can see rates and cost; Warehouse sees neither', async () => {
    assert.equal((await t.get('/rates', salesAdmin.token)).status, 200);
    assert.equal((await t.get('/rates', warehouse.token)).status, 403);

    const asAdmin = await t.get(`/stock/skus/${fixture.skuId}`, salesAdmin.token);
    const asWarehouse = await t.get(`/stock/skus/${fixture.skuId}`, warehouse.token);
    assert.equal(asWarehouse.status, 200);
    assert.equal(asAdmin.body.batches[0].cost_per_box, null, 'fixture batch has no cost, but the field is present');
    assert.equal(asWarehouse.body.batches[0].cost_per_box, null);

    const items = await t.get(`/items?manufacturer_id=${fixture.manufacturerId}`, warehouse.token);
    assert.equal(items.body[0].skus[0].r1, null, 'rates hidden from warehouse in item list');
    const itemsAdmin = await t.get(`/items?manufacturer_id=${fixture.manufacturerId}`, salesAdmin.token);
    assert.equal(itemsAdmin.body[0].skus[0].r1, 2000);
  });

  it('cannot receive stock', async () => {
    const r = await t.post('/receipts', salesAdmin.token, {
      receipt_date: today(), manufacturer_id: fixture.manufacturerId, vehicle_no: 'X',
      lines: [{ item_id: fixture.itemId, mrp: 150, expiry: month(6), qty: 1 }],
    });
    assert.equal(r.status, 403);
  });

  it('only sees the stock value when allowed to see cost', async () => {
    assert.ok('stock_value' in (await t.get('/alerts', salesAdmin.token)).body);
    assert.ok(!('stock_value' in (await t.get('/alerts', warehouse.token)).body));
  });
});

describe('Warehouse', () => {
  it('can receive stock, but any cost it sends is dropped (cost is admin-only)', async () => {
    const r = await t.post('/receipts', warehouse.token, {
      receipt_date: today(), manufacturer_id: fixture.manufacturerId, vehicle_no: 'TN01',
      lines: [{ item_id: fixture.itemId, mrp: 150, expiry: month(6), qty: 5, cost_per_box: 999 }],
    });
    assert.equal(r.status, 200);
    const [b] = await t.sql('SELECT cost_per_box FROM batch WHERE id = $1', [r.body.batches[0].id]);
    assert.equal(b.cost_per_box, null);
  });

  it('cannot set batch cost; Sales Admin can', async () => {
    assert.equal((await t.put(`/batches/${fixture.batchId}/cost`, warehouse.token, { cost_per_box: 1 })).status, 403);
    assert.equal((await t.put(`/batches/${fixture.batchId}/cost`, salesAdmin.token, { cost_per_box: 1500 })).status, 200);
  });

  it('cannot read the activity log', async () => {
    assert.deepEqual((await t.get('/audit', warehouse.token)).body, []);
  });
});
