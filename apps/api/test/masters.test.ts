import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { month, startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
before(async () => { t = await startTestApp(); });
after(async () => { await t.close(); });

describe('users', () => {
  const base = { full_name: 'Test User', role: 'RECEIVING_AGENT' };

  it('has exactly one persona per user, from the five (R10)', async () => {
    assert.equal((await t.post('/users', t.adminToken, { ...base, role: 'EMPLOYEE', username: 'old', password: 'secret12' })).status, 400);
    assert.equal((await t.post('/users', t.adminToken, { ...base, role: 'SALES_ADMIN', username: 'old', password: 'secret12' })).status, 400);
    const caps = async (role: string) => {
      const username = `p_${role.toLowerCase()}`;
      assert.equal((await t.post('/users', t.adminToken, { full_name: role, role, username, password: 'secret12' })).status, 200, role);
      return (await t.get('/auth/me', await t.login(username, 'secret12'))).body.caps as string[];
    };
    const receiving = await caps('RECEIVING_AGENT');
    const delivery = await caps('DELIVERY_AGENT');
    const rep = await caps('SALES_REP');
    const admin = await caps('ADMIN');
    assert.ok(receiving.includes('stock.receive') && receiving.includes('returns.record') && !receiving.includes('dispatch.scan'));
    assert.deepEqual([...delivery].sort(), ['dispatch.scan', 'items.view'], 'loads Delivery Notes, nothing else');
    assert.ok(rep.includes('orders.create') && !rep.includes('orders.manage'));
    assert.ok(admin.includes('items.group') && !admin.includes('dispatch.scan') && !admin.includes('returns.record'));
  });

  it('treats phone as optional, but it must be 10 digits when given', async () => {
    const rep = { ...base, role: 'SALES_REP', password: 'secret12' };
    assert.equal((await t.post('/users', t.adminToken, { ...rep, username: 'rep0' })).status, 200);
    assert.equal((await t.post('/users', t.adminToken, { ...rep, username: 'rep1', phone: '12345' })).status, 400);
    assert.equal((await t.post('/users', t.adminToken, { ...rep, username: 'rep2', phone: '9876500001' })).status, 200);
  });

  it('requires a username and password for everyone', async () => {
    assert.equal((await t.post('/users', t.adminToken, { ...base })).status, 400);
    assert.equal((await t.post('/users', t.adminToken, { ...base, username: 'wh' })).status, 400);
    assert.equal((await t.post('/users', t.adminToken, { ...base, username: 'wh', password: '123' })).status, 400);
    assert.equal((await t.post('/users', t.adminToken, { ...base, username: 'wh', password: 'secret12' })).status, 200);
  });

  it('rejects duplicate usernames and phones', async () => {
    assert.equal((await t.post('/users', t.adminToken, { ...base, username: 'wh', password: 'secret12' })).status, 409);
    assert.equal((await t.post('/users', t.adminToken, { ...base, role: 'SALES_REP', username: 'rep3', password: 'secret12', phone: '9876500001' })).status, 409);
  });

  it('stops a Super Admin from deactivating or demoting themselves', async () => {
    const [me] = await t.sql("SELECT id FROM app_user WHERE username = 'superadmin'");
    const self = { full_name: 'Management', username: 'superadmin', role: 'SUPER_ADMIN' };
    assert.equal((await t.put(`/users/${me.id}`, t.adminToken, { ...self, active: false })).status, 400);
    assert.equal((await t.put(`/users/${me.id}`, t.adminToken, { ...self, role: 'ADMIN' })).status, 400);
  });

  it('never deletes users and never returns password hashes', async () => {
    const list = await t.get('/users', t.adminToken);
    assert.ok(list.body.length >= 4);
    assert.ok(list.body.every((u: any) => !('password_hash' in u)));
    assert.equal((await t.call('DELETE', '/users/1', { token: t.adminToken })).status, 404, 'no delete route exists');
  });

  it('keeps the password when editing without a new one', async () => {
    const u = await t.makeUser('ADMIN');
    const r = await t.put(`/users/${u.id}`, t.adminToken, { full_name: 'Renamed', username: u.username, role: 'ADMIN' });
    assert.equal(r.status, 200);
    assert.ok(await t.login(u.username, u.password));
  });
});

describe('settings', () => {
  it('readable by any signed-in user, saved by Super Admin', async () => {
    assert.equal((await t.put('/settings', t.adminToken, { company_name: 'VA TEST', near_expiry_days: '45' })).status, 200);
    const wh = await t.makeUser('RECEIVING');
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

  it('filters stores by district, area and search text; hides archived ones', async () => {
    const id = (await t.post('/stores', t.adminToken, { name: 'Old Shop', area_id: areaId, rate_tier: 1, distance: 'NEAR', mobile: '9443776303' })).body.id;
    assert.equal((await t.get(`/stores?q=9443776303`, t.adminToken)).body.length, 1);
    assert.ok((await t.get(`/stores?district_id=${districtId}`, t.adminToken)).body.every((s: any) => s.district === 'DHARMAPURI'));
    assert.ok((await t.get(`/stores?area_id=${otherAreaId}`, t.adminToken)).body.every((s: any) => s.area === 'HOSUR'));
    assert.equal((await t.post(`/stores/${id}/archive`, t.adminToken, { reason: 'CLOSED' })).status, 200);
    assert.equal((await t.get('/stores?q=old shop', t.adminToken)).body.length, 0);
    assert.equal((await t.get('/stores?q=old shop&archived=true', t.adminToken)).body.length, 0, 'there is no archived list');
    assert.equal((await t.sql('SELECT archived_reason FROM store WHERE id = $1', [id]))[0].archived_reason, 'CLOSED');
  });

  it('an Admin archives a store with a reason; not while it has orders not invoiced yet (R41a)', async () => {
    const admin = await t.makeUser('ADMIN');
    const rep = await t.makeUser('REP');
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const archive = (body: any, tok = admin.token) => t.post(`/stores/${storeId}/archive`, tok, body);
    assert.equal((await archive({ reason: 'OTHER' })).status, 400, 'Other needs a note');
    assert.equal((await archive({ reason: 'CLOSED' }, rep.token)).status, 403);

    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 2 }]);
    const blocked = await archive({ reason: 'NOT_ORDERING' });
    assert.equal(blocked.status, 409);
    assert.match(blocked.body.error, /not invoiced yet/);
    assert.equal((await t.post(`/orders/${o.orderId}/cancel`, rep.token)).status, 200, 'the rep cancels the open order');

    const ok = await archive({ reason: 'NOT_ORDERING', note: 'No orders since June' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await t.post('/orders', rep.token, { store_id: storeId, lines: [] })).status, 400, "can't order for an archived store");
    assert.equal((await archive({ reason: 'CLOSED' })).status, 409, 'already archived');

    assert.equal((await t.post(`/stores/${storeId}/restore`, admin.token)).status, 403, 'restoring is a Super Admin safety valve');
    assert.equal((await t.post(`/stores/${storeId}/restore`, t.adminToken)).status, 200);
    assert.equal((await t.post(`/stores/${storeId}/restore`, t.adminToken)).status, 409);
    assert.equal((await t.sql('SELECT active, archived_reason FROM store WHERE id = $1', [storeId]))[0].active, true);
  });

  it('a Sales Rep adds stores (with a new district or area if needed) at R1; editing and archiving stay with Admins (R41)', async () => {
    const rep = await t.makeUser('REP');
    const area = await t.post('/areas', rep.token, { district_id: districtId, name: t.unique('NEW TOWN ') });
    assert.equal(area.status, 200, JSON.stringify(area.body));
    const made = await t.post('/stores', rep.token, { name: t.unique('Rep Shop '), area_id: area.body.id, rate_tier: 3, distance: 'FAR' });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const [st] = await t.sql('SELECT rate_tier, distance FROM store WHERE id = $1', [made.body.id]);
    assert.deepEqual([st.rate_tier, st.distance], [1, 'FAR'], 'the rep cannot set a cheaper tier');
    assert.equal((await t.put(`/stores/${made.body.id}`, rep.token, { name: 'X', area_id: area.body.id, rate_tier: 3, distance: 'FAR' })).status, 403);
    assert.equal((await t.post(`/stores/${made.body.id}/archive`, rep.token, { reason: 'CLOSED' })).status, 403);
    const district = await t.post('/districts', rep.token, { name: t.unique('NEW DISTRICT ') });
    assert.equal(district.status, 200, 'a rep can add a district for a new store');
    assert.equal((await t.put(`/districts/${district.body.id}`, rep.token, { name: 'RENAMED', active: true })).status, 403, 'but not rename one');
    for (const kind of ['RECEIVING', 'DELIVERY'] as const) {
      assert.equal((await t.post('/stores', (await t.makeUser(kind)).token, { name: 'X', area_id: area.body.id, rate_tier: 1, distance: 'NEAR' })).status, 403, kind);
    }
    const admin = await t.makeUser('ADMIN');
    assert.equal((await t.put(`/stores/${made.body.id}`, admin.token, { name: 'Rep Shop fixed', area_id: area.body.id, rate_tier: 2, distance: 'FAR' })).status, 200,
      'an Admin sets the tier');
  });

  it('lets reps view stores; the Receiving and Delivery Agents have no Stores screen', async () => {
    assert.equal((await t.get('/stores', (await t.makeUser('REP')).token)).status, 200);
    for (const kind of ['RECEIVING', 'DELIVERY'] as const) assert.equal((await t.get('/stores', (await t.makeUser(kind)).token)).status, 403, kind);
  });
});

describe('items and rates (R1 ≥ R2 ≥ R3), set only on Approvals', () => {
  let skuId: number;
  let requestId: number;
  const approve = (rates: any) => t.post(`/receipt-requests/${requestId}/approve`, t.adminToken, { lines: [{ index: 0, rates }] });

  before(async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const r = await t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 175, expiry: month(10), qty: 5 }]);
    skuId = r.body.batches[0].sku_id;
    requestId = r.body.request_id;
  });

  it('a newly received MRP has no rates until its receipt is approved', async () => {
    const row = (await t.get('/stock', t.adminToken)).body.find((s: any) => s.sku_id === skuId);
    assert.deepEqual([row.rated, row.r1], [false, null]);
  });

  it('rejects rates out of order with a clear message', async () => {
    const r = await approve({ r1: 1300, r2: 1310, r3: 1200 });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'Line 1: R1 (1300) must be at least R2 (1310)');
    assert.equal((await approve({ r1: 1300, r2: 1200, r3: 1250 })).body.error, 'Line 1: R2 (1200) must be at least R3 (1250)');
  });

  it('only accepts numbers with at most 2 decimals', async () => {
    for (const bad of [{ r1: '1200', r2: 1100, r3: 1000 }, { r1: 1200.555, r2: 1100, r3: 1000 }, { r1: -1, r2: -2, r3: -3 }, { r1: 0, r2: 0, r3: 0 }, { r1: 1200, r2: 1100 }]) {
      assert.equal((await approve(bad)).status, 400, JSON.stringify(bad));
    }
  });

  it('accepts equal rates, records who set them, shows them on Inventory and logs before and after', async () => {
    assert.equal((await approve({ r1: 1157, r2: 1134, r3: 1134 })).status, 200);
    const [s] = await t.sql('SELECT r1, r2, r3, rates_set_by IS NOT NULL AS by FROM sku WHERE id = $1', [skuId]);
    assert.deepEqual(s, { r1: 1157, r2: 1134, r3: 1134, by: true });
    const row = (await t.get('/stock', t.adminToken)).body.find((x: any) => x.sku_id === skuId);
    assert.deepEqual([row.rated, Number(row.r1), Number(row.r2), Number(row.r3)], [true, 1157, 1134, 1134]);
    const [a] = await t.sql("SELECT details FROM audit_log WHERE action = 'SET_RATES' AND entity_id = $1 ORDER BY id DESC LIMIT 1", [String(skuId)]);
    assert.deepEqual(a.details.after, { r1: 1157, r2: 1134, r3: 1134 });
    assert.deepEqual(a.details.before, { r1: null, r2: null, r3: null });
  });

  it('the database itself refuses out-of-order rates', async () => {
    await assert.rejects(t.sql('UPDATE sku SET r3 = r1 + 1 WHERE id = $1', [skuId]), /sku_rate_order/);
    await assert.rejects(t.sql('UPDATE sku SET r1 = 10, r2 = NULL, r3 = NULL WHERE id = $1', [skuId]), /check constraint/);
  });

  it('an MRP only comes into being when stock with that MRP is received', async () => {
    const { itemId } = await t.makeItem();
    assert.equal((await t.post('/skus', t.adminToken, { item_id: itemId, mrp: 250 })).status, 404);
    assert.equal((await t.sql('SELECT count(*)::int AS n FROM sku WHERE item_id = $1', [itemId]))[0].n, 0);
  });

  it('groups items so screens can filter by group, and search finds the group name', async () => {
    const { manufacturerId } = await t.makeItem();
    const add = (name: string, item_group: string) => t.post('/items', t.adminToken, { manufacturer_id: manufacturerId, name, item_group });
    const big = (await add('10double egg', 'Double Egg')).body.id;
    const small = (await add('5 double egg', 'Double Egg')).body.id;
    await add('King Toy jar', 'King Toy');
    for (const [itemId, mrp] of [[big, 300], [big, 450], [small, 300]]) {
      await t.sql('INSERT INTO sku (item_id, mrp) VALUES ($1, $2)', [itemId, mrp]);
    }

    const groups = await t.get(`/item-groups?manufacturer_id=${manufacturerId}`, t.adminToken);
    assert.deepEqual(groups.body.map((g: any) => [g.name, g.item_count]), [['Double Egg', 2], ['King Toy', 1], ['Test group', 1]]);

    const inv = await t.get(`/stock?manufacturer_id=${manufacturerId}&item_group=Double%20Egg`, t.adminToken);
    assert.deepEqual(inv.body.map((s: any) => `${s.item}@${Number(s.mrp)}`), ['10double egg@300', '10double egg@450', '5 double egg@300']);
    assert.ok(inv.body.every((s: any) => s.item_group === 'Double Egg'));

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
    // Other capitals are the same item; another unit is a separate product (R18a).
    assert.equal((await t.post('/items', t.adminToken, { ...item, name: 'GO POP JAR' })).status, 409);
    assert.equal((await t.post('/items', t.adminToken, { ...item, name: 'go pop jar', content: '24 JAR' })).status, 200);
    const other = (await t.post('/items', t.adminToken, { ...item, name: 'Go pop tub' })).body.id;
    assert.equal((await t.put(`/items/${other}`, t.adminToken, { ...item, name: 'go POP jar' })).status, 409, 'nor by renaming');
    assert.equal((await t.put(`/items/${other}`, t.adminToken, { ...item, name: 'Go Pop Tub', item_group: 'Tubs' })).status, 200, 'its own name in new capitals');
  });

  it("groups are optional, and an Admin or Super Admin can set, change or clear them for many items at once (R11d)", async () => {
    const { manufacturerId, itemId } = await t.makeItem();
    const other = (await t.post('/items', t.adminToken, { manufacturer_id: manufacturerId, name: 'No group jar' })).body.id;
    assert.ok(other, 'a new item needs no group');
    const admin = await t.makeUser('ADMIN');
    const set = (tok: string, item_ids: number[], item_group: string) => t.put('/items/group', tok, { item_ids, item_group });
    assert.equal((await set(admin.token, [itemId, other], 'Fizz')).status, 200);
    const groups = async () => (await t.sql('SELECT item_group FROM item WHERE id = ANY($1) ORDER BY id', [[itemId, other]])).map((r: any) => r.item_group);
    assert.deepEqual(await groups(), ['Fizz', 'Fizz']);
    assert.equal((await set(t.adminToken, [other], 'Buzz')).status, 200, 'and change it later');
    assert.equal((await set(admin.token, [itemId], '')).status, 200, 'or clear it');
    assert.deepEqual(await groups(), ['', 'Buzz']);
    const ungrouped = (await t.get(`/items?manufacturer_id=${manufacturerId}&ungrouped=true`, admin.token)).body.map((i: any) => i.id);
    assert.ok(ungrouped.includes(itemId) && !ungrouped.includes(other));
    const all = (await t.get(`/items?manufacturer_id=${manufacturerId}&ungrouped=false`, admin.token)).body.map((i: any) => i.id);
    assert.ok(all.includes(itemId) && all.includes(other), '"false" means false');
    assert.equal((await t.get('/items?ungrouped=maybe', admin.token)).status, 400);
    // The Inventory page (one tab for stock and products) filters the same way and carries what Edit needs.
    await t.receive(t.adminToken, manufacturerId, [{ item_id: itemId, mrp: 40, expiry: month(10), qty: 1 }, { item_id: other, mrp: 40, expiry: month(10), qty: 1 }]);
    const inv = (await t.get(`/stock?manufacturer_id=${manufacturerId}&ungrouped=true`, admin.token)).body;
    assert.deepEqual([...new Set(inv.map((s: any) => s.item_id))], [itemId], 'only the ungrouped item');
    assert.ok('min_stock' in inv[0] && inv[0].active === true && inv[0].manufacturer_id === manufacturerId);
    for (const kind of ['RECEIVING', 'DELIVERY', 'REP'] as const) {
      assert.equal((await set((await t.makeUser(kind)).token, [itemId], 'Nope')).status, 403, kind);
    }
    assert.equal((await set(admin.token, [999999], 'X')).status, 404);
    const [it0] = await t.sql('SELECT name FROM item WHERE id = $1', [itemId]);
    assert.equal((await t.put(`/items/${itemId}`, t.adminToken, { manufacturer_id: (await t.makeItem()).manufacturerId, name: it0.name })).status, 400,
      "an item's company still can't change");
  });

  it("a manufacturer can be retired but not renamed", async () => {
    const { manufacturerId } = await t.makeItem();
    const [m] = await t.sql('SELECT name FROM manufacturer WHERE id = $1', [manufacturerId]);
    assert.equal((await t.put(`/manufacturers/${manufacturerId}`, t.adminToken, { name: 'RENAMED', active: true })).status, 400);
    assert.equal((await t.put(`/manufacturers/${manufacturerId}`, t.adminToken, { name: m.name, active: false })).status, 200);
    assert.equal((await t.put(`/manufacturers/${manufacturerId}`, t.adminToken, { active: true })).status, 200);
    assert.equal((await t.sql('SELECT name FROM manufacturer WHERE id = $1', [manufacturerId]))[0].name, m.name);
  });
});

describe('rates (only the Super Admin sets them, on Approvals, R11a)', () => {
  it('the Admin and the Sales Rep (who quotes them) see R1/R2/R3 on Inventory but cannot set them; the agents have no Inventory', async () => {
    const f = await t.stockedItem(3);
    const admin = await t.makeUser('ADMIN');
    const row = (await t.get('/stock', admin.token)).body.find((s: any) => s.sku_id === f.skuId);
    assert.deepEqual([Number(row.r1), Number(row.r2), Number(row.r3)], [2000, 1950, 1900]);
    const rep = await t.makeUser('REP');
    const repRow = (await t.get('/stock', rep.token)).body.find((s: any) => s.sku_id === f.skuId);
    assert.deepEqual([Number(repRow.r1), Number(repRow.r2), Number(repRow.r3)], [2000, 1950, 1900]);
    assert.equal((await t.get('/stock', (await t.makeUser('RECEIVING')).token)).status, 403);
    assert.equal((await t.put(`/skus/${f.skuId}/rates`, admin.token, { r1: 1, r2: 1, r3: 1 })).status, 404, 'no Rate Update');
    assert.equal((await t.post(`/skus/${f.skuId}/rate-requests`, admin.token, { r1: 1, r2: 1, r3: 1 })).status, 404, 'no proposals');
  });
});

describe('item units (rule 18)', () => {
  it('offers packaging and item-pack units in use, most used first, then common ones', async () => {
    const wh = await t.makeUser('RECEIVING');
    const { manufacturerId } = await t.makeItem();
    for (const content of ['24 TUB', '12 TUB', '6 TUB']) {
      await t.post('/items', t.adminToken, { manufacturer_id: manufacturerId, name: t.unique('Unit item '), unit: 'CRATE', content });
    }
    const u = (await t.get('/item-units', wh.token)).body;
    assert.ok(u.packaging.includes('BOX') && u.packaging.includes('CRATE'));
    assert.ok(u.pack.indexOf('TUB') < u.pack.indexOf('KG'), 'units in use come before the common list');
    assert.ok(u.pack.includes('JAR'), 'the count is not part of the unit');
    assert.ok(!u.pack.some((x: string) => /^\d/.test(x)));
  });
});
