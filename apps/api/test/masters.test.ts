import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { month, startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
before(async () => { t = await startTestApp(); });
after(async () => { await t.close(); });

describe('users', () => {
  const base = { full_name: 'Test User', role: 'EMPLOYEE' };

  it('requires an employee to be a Sales Rep, Warehouse, or both', async () => {
    const r = await t.post('/users', t.adminToken, { ...base, username: 'nobody', password: 'secret12' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Sales Rep, Warehouse, or both/);
  });

  it('treats phone as optional, but it must be 10 digits when given', async () => {
    const rep = { ...base, is_sales_rep: true, password: 'secret12' };
    assert.equal((await t.post('/users', t.adminToken, { ...rep, username: 'rep0' })).status, 200);
    assert.equal((await t.post('/users', t.adminToken, { ...rep, username: 'rep1', phone: '12345' })).status, 400);
    assert.equal((await t.post('/users', t.adminToken, { ...rep, username: 'rep2', phone: '9876500001' })).status, 200);
  });

  it('requires a username and password for everyone else', async () => {
    assert.equal((await t.post('/users', t.adminToken, { ...base, is_warehouse: true })).status, 400);
    assert.equal((await t.post('/users', t.adminToken, { ...base, is_warehouse: true, username: 'wh' })).status, 400);
    assert.equal((await t.post('/users', t.adminToken, { ...base, is_warehouse: true, username: 'wh', password: '123' })).status, 400);
    assert.equal((await t.post('/users', t.adminToken, { ...base, is_warehouse: true, username: 'wh', password: 'secret12' })).status, 200);
  });

  it('rejects duplicate usernames and phones', async () => {
    assert.equal((await t.post('/users', t.adminToken, { ...base, is_warehouse: true, username: 'wh', password: 'secret12' })).status, 409);
    assert.equal((await t.post('/users', t.adminToken, { ...base, is_sales_rep: true, username: 'rep3', password: 'secret12', phone: '9876500001' })).status, 409);
  });

  it('lets an employee be both Sales Rep and Warehouse', async () => {
    const r = await t.post('/users', t.adminToken, { ...base, is_sales_rep: true, is_warehouse: true, phone: '9876500002', username: 'both', password: 'secret12' });
    assert.equal(r.status, 200);
    const tok = await t.login('both', 'secret12');
    assert.ok((await t.get('/auth/me', tok)).body.caps.includes('stock.receive'));
  });

  it('stops a Super Admin from deactivating or demoting themselves', async () => {
    const [me] = await t.sql("SELECT id FROM app_user WHERE username = 'superadmin'");
    const self = { full_name: 'Management', username: 'superadmin', role: 'SUPER_ADMIN' };
    assert.equal((await t.put(`/users/${me.id}`, t.adminToken, { ...self, active: false })).status, 400);
    assert.equal((await t.put(`/users/${me.id}`, t.adminToken, { ...self, role: 'SALES_ADMIN' })).status, 400);
  });

  it('never deletes users and never returns password hashes', async () => {
    const list = await t.get('/users', t.adminToken);
    assert.ok(list.body.length >= 4);
    assert.ok(list.body.every((u: any) => !('password_hash' in u)));
    assert.equal((await t.call('DELETE', '/users/1', { token: t.adminToken })).status, 404, 'no delete route exists');
  });

  it('keeps the password when editing without a new one', async () => {
    const u = await t.makeUser('SALES_ADMIN');
    const r = await t.put(`/users/${u.id}`, t.adminToken, { full_name: 'Renamed', username: u.username, role: 'SALES_ADMIN' });
    assert.equal(r.status, 200);
    assert.ok(await t.login(u.username, u.password));
  });
});

describe('settings', () => {
  it('readable by any signed-in user, saved by Super Admin', async () => {
    assert.equal((await t.put('/settings', t.adminToken, { company_name: 'VA TEST', near_expiry_days: '45' })).status, 200);
    const wh = await t.makeUser('WAREHOUSE');
    const s = await t.get('/settings', wh.token);
    assert.equal(s.body.company_name, 'VA TEST');
    assert.equal(s.body.near_expiry_days, '45');
  });

  it('rejects unknown keys and non-numeric day counts, saving nothing', async () => {
    assert.equal((await t.put('/settings', t.adminToken, { company_name: 'X', not_a_setting: '1' })).status, 400);
    assert.equal((await t.put('/settings', t.adminToken, { near_expiry_days: 'sixty' })).status, 400);
    assert.equal((await t.get('/settings', t.adminToken)).body.company_name, 'VA TEST');
  });
});

describe('districts, areas and stores', () => {
  let districtId: number, areaId: number, otherAreaId: number;

  before(async () => {
    districtId = (await t.post('/districts', t.adminToken, { name: 'dharmapuri' })).body.id;
    areaId = (await t.post('/areas', t.adminToken, { district_id: districtId, name: 'kadathur' })).body.id;
    const other = (await t.post('/districts', t.adminToken, { name: 'Krishnagiri' })).body.id;
    otherAreaId = (await t.post('/areas', t.adminToken, { district_id: other, name: 'Hosur' })).body.id;
  });

  it('stores names in capitals', async () => {
    const d = await t.get('/districts', t.adminToken);
    assert.ok(d.body.some((x: any) => x.name === 'DHARMAPURI' && x.areas.some((a: any) => a.name === 'KADATHUR')));
  });

  it('rejects duplicate district and area names', async () => {
    assert.equal((await t.post('/districts', t.adminToken, { name: 'Dharmapuri' })).status, 409);
    assert.equal((await t.post('/areas', t.adminToken, { district_id: districtId, name: 'Kadathur' })).status, 409);
  });

  it('takes the district from the area, so they always match', async () => {
    const r = await t.post('/stores', t.adminToken, { name: 'Murugan Stores', area_id: otherAreaId, rate_tier: 2, distance: 'FAR' });
    assert.equal(r.status, 200);
    const [s] = await t.sql('SELECT s.name, d.name AS district, s.rate_tier, s.distance FROM store s JOIN district d ON d.id = s.district_id WHERE s.id = $1', [r.body.id]);
    assert.deepEqual(s, { name: 'MURUGAN STORES', district: 'KRISHNAGIRI', rate_tier: 2, distance: 'FAR' });
  });

  it('validates rate tier, distance, PIN and area', async () => {
    const ok = { name: 'Valid', area_id: areaId, rate_tier: 1, distance: 'NEAR' };
    assert.equal((await t.post('/stores', t.adminToken, { ...ok, rate_tier: 4 })).status, 400);
    assert.equal((await t.post('/stores', t.adminToken, { ...ok, distance: 'MEDIUM' })).status, 400);
    assert.equal((await t.post('/stores', t.adminToken, { ...ok, pin: '6360' })).status, 400);
    assert.equal((await t.post('/stores', t.adminToken, { ...ok, area_id: 99999 })).status, 400);
    assert.equal((await t.post('/stores', t.adminToken, { ...ok, pin: '636701' })).status, 200);
  });

  it('filters stores by district, area and search text; hides inactive ones', async () => {
    const id = (await t.post('/stores', t.adminToken, { name: 'Old Shop', area_id: areaId, rate_tier: 1, distance: 'NEAR', mobile: '9443776303' })).body.id;
    assert.equal((await t.get(`/stores?q=9443776303`, t.adminToken)).body.length, 1);
    assert.ok((await t.get(`/stores?district_id=${districtId}`, t.adminToken)).body.every((s: any) => s.district === 'DHARMAPURI'));
    assert.ok((await t.get(`/stores?area_id=${otherAreaId}`, t.adminToken)).body.every((s: any) => s.area === 'HOSUR'));
    await t.put(`/stores/${id}`, t.adminToken, { name: 'Old Shop', area_id: areaId, rate_tier: 1, distance: 'NEAR', active: false });
    assert.equal((await t.get('/stores?q=old shop', t.adminToken)).body.length, 0);
    assert.equal((await t.get('/stores?q=old shop&include_inactive=true', t.adminToken)).body.length, 1);
  });

  it('lets reps and warehouse staff view stores', async () => {
    const wh = await t.makeUser('WAREHOUSE');
    assert.equal((await t.get('/stores', wh.token)).status, 200);
  });
});

describe('items and rates (R1 ≥ R2 ≥ R3)', () => {
  let skuId: number;

  before(async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const r = await t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 175, expiry: month(10), qty: 5 }]);
    skuId = r.body.batches[0].sku_id;
  });

  it('a newly received MRP has no rates and shows as pending', async () => {
    const pending = await t.get('/rates?pending=true', t.adminToken);
    assert.ok(pending.body.some((s: any) => s.id === skuId && s.r1 === null));
    const stock = await t.get('/stock', t.adminToken);
    assert.equal(stock.body.find((s: any) => s.sku_id === skuId).rated, false);
  });

  it('rejects rates out of order with a clear message', async () => {
    const r = await t.put(`/skus/${skuId}/rates`, t.adminToken, { r1: 1300, r2: 1310, r3: 1200 });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'R1 (1300) must be at least R2 (1310)');
    const r2 = await t.put(`/skus/${skuId}/rates`, t.adminToken, { r1: 1300, r2: 1200, r3: 1250 });
    assert.equal(r2.body.error, 'R2 (1200) must be at least R3 (1250)');
  });

  it('accepts equal rates and records who set them', async () => {
    assert.equal((await t.put(`/skus/${skuId}/rates`, t.adminToken, { r1: 1157, r2: 1134, r3: 1134 })).status, 200);
    const [s] = await t.sql('SELECT r1, r2, r3, rates_set_by IS NOT NULL AS by FROM sku WHERE id = $1', [skuId]);
    assert.deepEqual(s, { r1: 1157, r2: 1134, r3: 1134, by: true });
    const pending = await t.get('/rates?pending=true', t.adminToken);
    assert.ok(!pending.body.some((x: any) => x.id === skuId));
  });

  it('logs the before and after rates', async () => {
    const [a] = await t.sql("SELECT details FROM audit_log WHERE action = 'SET_RATES' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [String(skuId)]);
    assert.deepEqual(a.details.after, { r1: 1157, r2: 1134, r3: 1134 });
    assert.deepEqual(a.details.before, { r1: null, r2: null, r3: null });
  });

  it('only accepts numbers with at most 2 decimals', async () => {
    for (const bad of [{ r1: '1200', r2: 1100, r3: 1000 }, { r1: 1200.555, r2: 1100, r3: 1000 }, { r1: -1, r2: -2, r3: -3 }, { r1: 0, r2: 0, r3: 0 }, { r1: 1200, r2: 1100 }]) {
      assert.equal((await t.put(`/skus/${skuId}/rates`, t.adminToken, bad)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await t.put(`/skus/${skuId}/rates`, t.adminToken, { r1: 1200.5, r2: 1100.25, r3: 1000 })).status, 200);
  });

  it('the database itself refuses out-of-order rates', async () => {
    await assert.rejects(t.sql('UPDATE sku SET r3 = r1 + 1 WHERE id = $1', [skuId]), /sku_rate_order/);
    await assert.rejects(t.sql('UPDATE sku SET r1 = 10, r2 = NULL, r3 = NULL WHERE id = $1', [skuId]), /check constraint/);
  });

  it('allows an MRP to be added before stock arrives, but not twice', async () => {
    const { itemId } = await t.makeItem();
    assert.equal((await t.post('/skus', t.adminToken, { item_id: itemId, mrp: 250 })).status, 200);
    assert.equal((await t.post('/skus', t.adminToken, { item_id: itemId, mrp: 250 })).status, 409);
  });

  it('groups items so screens can filter by group, and search finds the group name', async () => {
    const { manufacturerId } = await t.makeItem();
    const add = (name: string, item_group: string) => t.post('/items', t.adminToken, { manufacturer_id: manufacturerId, name, item_group });
    const big = (await add('10double egg', 'Double Egg')).body.id;
    const small = (await add('5 double egg', 'Double Egg')).body.id;
    await add('King Toy jar', 'King Toy');
    for (const [itemId, mrp] of [[big, 300], [big, 450], [small, 300]]) {
      assert.equal((await t.post('/skus', t.adminToken, { item_id: itemId, mrp })).status, 200);
    }

    const groups = await t.get(`/item-groups?manufacturer_id=${manufacturerId}`, t.adminToken);
    assert.deepEqual(groups.body.map((g: any) => [g.name, g.item_count]), [['Double Egg', 2], ['King Toy', 1], ['Test group', 1]]);

    const rates = await t.get(`/rates?manufacturer_id=${manufacturerId}&item_group=Double%20Egg`, t.adminToken);
    assert.deepEqual(rates.body.map((s: any) => `${s.item}@${s.mrp}`), ['10double egg@300', '10double egg@450', '5 double egg@300']);
    assert.ok(rates.body.every((s: any) => s.item_group === 'Double Egg'));

    const items = await t.get(`/items?manufacturer_id=${manufacturerId}&q=double%20egg`, t.adminToken);
    assert.equal(items.body.length, 2);
    const stock = await t.get(`/stock?manufacturer_id=${manufacturerId}&item_group=Double%20Egg`, t.adminToken);
    assert.equal(stock.body.length, 3);
  });

  it('rejects duplicate item names within a manufacturer', async () => {
    const { manufacturerId } = await t.makeItem();
    const item = { manufacturer_id: manufacturerId, name: 'Go pop jar', item_group: 'Go Pop' };
    assert.equal((await t.post('/items', t.adminToken, item)).status, 200);
    assert.equal((await t.post('/items', t.adminToken, item)).status, 409);
  });

  it('requires a group on a new item, and once set it cannot be cleared', async () => {
    const { manufacturerId } = await t.makeItem();
    const item = { manufacturer_id: manufacturerId, name: 'Fizz jar' };
    for (const item_group of [undefined, '', '   ']) {
      const r = await t.post('/items', t.adminToken, { ...item, item_group });
      assert.equal(r.status, 400);
      assert.equal(r.body.error, 'Choose a group for the item');
    }
    const id = (await t.post('/items', t.adminToken, { ...item, item_group: 'Fizz' })).body.id;
    assert.equal((await t.put(`/items/${id}`, t.adminToken, { ...item, item_group: '' })).status, 400);
    // Old imported items without a group can still be edited.
    const [old] = await t.sql("INSERT INTO item (manufacturer_id, name) VALUES ($1, 'Old item') RETURNING id", [manufacturerId]);
    assert.equal((await t.put(`/items/${old.id}`, t.adminToken, { manufacturer_id: manufacturerId, name: 'Old item', min_stock: 5 })).status, 200);
  });
});

describe('price approvals (Sales Admin proposes, Super Admin approves)', () => {
  let skuId: number;
  let salesAdmin: { id: number; token: string };
  const pending = async () => (await t.get('/rate-requests', t.adminToken)).body.filter((r: any) => r.sku_id === skuId);
  const rates = async () => (await t.sql('SELECT r1, r2, r3 FROM sku WHERE id = $1', [skuId]))[0];

  before(async () => {
    salesAdmin = await t.makeUser('SALES_ADMIN');
    const { manufacturerId, itemId } = await t.makeItem();
    const r = await t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 300, expiry: month(10), qty: 3 }]);
    skuId = r.body.batches[0].sku_id;
  });

  it('a Sales Admin cannot set rates directly, only propose; nothing changes until approved', async () => {
    assert.equal((await t.put(`/skus/${skuId}/rates`, salesAdmin.token, { r1: 2472, r2: 2400, r3: 2400 })).status, 403);
    const r = await t.post(`/skus/${skuId}/rate-requests`, salesAdmin.token, { r1: 2472, r2: 2400, r3: 2400 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(await rates(), { r1: null, r2: null, r3: null }, 'new MRP stays unrated (not orderable) until approved');
    const [p] = await pending();
    assert.deepEqual([p.r1, p.r2, p.r3, p.old_r1, p.requested_by_id], [2472, 2400, 2400, null, salesAdmin.id]);
    const row = (await t.get('/rates?pending=true', salesAdmin.token)).body.find((s: any) => s.id === skuId);
    assert.deepEqual([row.req_r1, row.req_r2, row.req_r3], [2472, 2400, 2400], 'Rate Update shows the pending proposal');
    assert.equal((await t.get('/alerts', t.adminToken)).body.rate_requests_pending >= 1, true);
  });

  it('checks R1 ≥ R2 ≥ R3 on proposals too', async () => {
    const r = await t.post(`/skus/${skuId}/rate-requests`, salesAdmin.token, { r1: 2400, r2: 2472, r3: 2400 });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'R1 (2400) must be at least R2 (2472)');
  });

  it('a new proposal replaces the pending one', async () => {
    assert.equal((await t.post(`/skus/${skuId}/rate-requests`, salesAdmin.token, { r1: 2500, r2: 2450, r3: 2400 })).status, 200);
    const p = await pending();
    assert.equal(p.length, 1);
    assert.equal(p[0].r1, 2500);
  });

  it('only a Super Admin can approve; approving applies the rates and logs who did what', async () => {
    const [p] = await pending();
    assert.equal((await t.post(`/rate-requests/${p.id}/approve`, salesAdmin.token, {})).status, 403);
    assert.equal((await t.post(`/rate-requests/${p.id}/approve`, t.adminToken, {})).status, 200);
    assert.deepEqual(await rates(), { r1: 2500, r2: 2450, r3: 2400 });
    assert.equal((await pending()).length, 0);
    assert.equal((await t.post(`/rate-requests/${p.id}/approve`, t.adminToken, {})).status, 409, 'cannot approve twice');
    const log = await t.sql("SELECT action FROM audit_log WHERE (entity = 'sku' AND entity_id = $1) OR (entity = 'rate_request' AND entity_id = $2) ORDER BY id",
      [String(skuId), String(p.id)]);
    assert.deepEqual(log.map((a: any) => a.action).slice(-3), ['PROPOSE_RATES', 'SET_RATES', 'APPROVE_RATES']);
  });

  it('a rejection needs a reason, changes nothing and is shown to the proposer', async () => {
    const id = (await t.post(`/skus/${skuId}/rate-requests`, salesAdmin.token, { r1: 9000, r2: 9000, r3: 9000 })).body.id;
    assert.equal((await t.post(`/rate-requests/${id}/reject`, t.adminToken, { reason: '' })).status, 400);
    assert.equal((await t.post(`/rate-requests/${id}/reject`, t.adminToken, { reason: 'Too high' })).status, 200);
    assert.deepEqual(await rates(), { r1: 2500, r2: 2450, r3: 2400 });
    const decided = (await t.get('/rate-requests?status=DECIDED', salesAdmin.token)).body.find((r: any) => r.id === id);
    assert.deepEqual([decided.status, decided.reject_reason], ['REJECTED', 'Too high']);
  });

  it('only the proposer can withdraw, and proposing the current rates is refused', async () => {
    assert.equal((await t.post(`/skus/${skuId}/rate-requests`, salesAdmin.token, { r1: 2500, r2: 2450, r3: 2400 })).status, 400);
    const id = (await t.post(`/skus/${skuId}/rate-requests`, salesAdmin.token, { r1: 2600, r2: 2500, r3: 2400 })).body.id;
    const other = await t.makeUser('SALES_ADMIN');
    assert.equal((await t.post(`/rate-requests/${id}/withdraw`, other.token, {})).status, 403);
    assert.equal((await t.post(`/rate-requests/${id}/withdraw`, salesAdmin.token, {})).status, 200);
    assert.equal((await pending()).length, 0);
  });

  it("a Super Admin's own edit applies directly", async () => {
    assert.equal((await t.put(`/skus/${skuId}/rates`, t.adminToken, { r1: 2700, r2: 2600, r3: 2600 })).status, 200);
    assert.deepEqual(await rates(), { r1: 2700, r2: 2600, r3: 2600 });
  });

  it('warehouse staff and reps cannot see or propose rates', async () => {
    const wh = await t.makeUser('WAREHOUSE');
    assert.equal((await t.get('/rate-requests', wh.token)).status, 403);
    assert.equal((await t.post(`/skus/${skuId}/rate-requests`, wh.token, { r1: 1, r2: 1, r3: 1 })).status, 403);
  });
});
