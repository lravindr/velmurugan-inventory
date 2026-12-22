import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { currentFy, month, startTestApp, type TestApp } from './helpers.js';

// R3: one order → one Delivery Note (the rep) → loaded and confirmed (any Delivery Agent) → one invoice (the rep).
let t: TestApp;
type User = Awaited<ReturnType<TestApp['makeUser']>>;
let rep: User, rep2: User, agent: User, agent2: User, admin: User;

before(async () => {
  t = await startTestApp();
  rep = await t.makeUser('REP');
  rep2 = await t.makeUser('REP');
  agent = await t.makeUser('DELIVERY');
  agent2 = await t.makeUser('DELIVERY');
  admin = await t.makeUser('ADMIN');
});
after(async () => { await t.close(); });

const stock = async (skuId: number) => (await t.get('/stock', t.adminToken)).body.find((s: any) => s.sku_id === skuId);
const scan = (dn: number, barcode: string, n = 1, tok = agent.token) => t.scanBoxes(dn, tok, barcode, n);
const lines = async (dn: number, tok = agent.token) => (await t.get(`/loads/${dn}`, tok)).body.lines;

/** A fresh item with `stocked` units, an order of `qty` for it, and that order's Delivery Note. */
async function handedOff(qty = 4, stocked = 10, who = rep) {
  const f = await t.stockedItem(stocked);
  const { storeId } = await t.makeStore(2);
  const o = await t.placeOrder(who.token, storeId, [{ sku_id: f.skuId, qty }]);
  const dn = await t.post(`/orders/${o.orderId}/delivery-note`, who.token);
  assert.equal(dn.status, 200, JSON.stringify(dn.body));
  return { f, storeId, orderId: o.orderId, dn: dn.body.id as number };
}

describe('Delivery Notes are picked up by any Delivery Agent (R3c)', () => {
  it('every Delivery Agent sees a waiting note; the first to scan takes it and the others lose it', async () => {
    const { f, dn } = await handedOff(2);
    for (const a of [agent, agent2]) assert.ok((await t.get('/loads', a.token)).body.some((l: any) => l.id === dn && !l.agent_id), 'waiting for anyone');
    assert.equal((await scan(dn, f.barcode, 1, agent2.token)).status, 200);
    assert.equal((await t.get(`/loads/${dn}`, agent.token)).status, 404, 'taken by the other agent');
    assert.equal((await scan(dn, f.barcode)).status, 404);
    assert.ok(!(await t.get('/loads', agent.token)).body.some((l: any) => l.id === dn));
    assert.ok((await t.get('/loads', agent2.token)).body.some((l: any) => l.id === dn && l.agent_id === agent2.id));
  });

  it('waiting notes are listed oldest first, so none is left at the bottom', async () => {
    const a = (await handedOff(1)).dn, b = (await handedOff(1)).dn, c = (await handedOff(1)).dn;
    const ids = (await t.get('/loads', agent.token)).body.filter((l: any) => !l.agent_id && l.status === 'OPEN').map((l: any) => l.id);
    assert.deepEqual(ids.filter((id: number) => [a, b, c].includes(id)), [a, b, c]);
  });

  it('only Delivery Agents (and the Super Admin) load; reps, Admins and Receiving Agents cannot', async () => {
    const { f, dn } = await handedOff(1);
    for (const u of [rep, admin, await t.makeUser('RECEIVING')]) {
      assert.equal((await t.get('/loads', u.token)).status, 403);
      assert.equal((await scan(dn, f.barcode, 1, u.token)).status, 403);
      assert.equal((await t.post(`/loads/${dn}/confirm`, u.token)).status, 403);
    }
    assert.equal((await t.post(`/loads/${dn}/cancel`, agent.token)).status, 404, 'an agent cannot cancel: there is no such action');
  });

  it('the Delivery Note lists the oldest batches first; another batch of the same item + MRP is a recorded swap (R36a)', async () => {
    const f = await t.stockedItem(5);                    // expires in 12 months
    const older = (await t.receiveApproved(f.manufacturerId, [{ item_id: f.itemId, mrp: 150, expiry: month(3), qty: 5 }])).body.batches[0];
    const { storeId } = await t.makeStore();
    const o = await t.placeOrder(rep.token, storeId, [{ sku_id: f.skuId, qty: 4 }]);
    const dn = (await t.post(`/orders/${o.orderId}/delivery-note`, rep.token)).body.id;
    const note = async (tok = agent.token) => (await t.get(`/loads/${dn}/delivery-note`, tok)).body.items.find((x: any) => x.sku_id === f.skuId);
    assert.deepEqual((await note()).to_load.map((x: any) => [x.barcode, x.qty]), [[older.barcode, 4]]);
    assert.ok(await note(rep.token), 'the rep prints it too');
    assert.equal((await t.get(`/loads/${dn}/delivery-note`, rep2.token)).status, 404, "but not another rep's");

    const swap = await scan(dn, f.barcode);
    assert.equal(swap.status, 200, JSON.stringify(swap.body));
    assert.equal(swap.body.swapped_for, older.barcode);
    assert.equal((await scan(dn, older.barcode, 3)).body.swapped_for, null);
    const n = await note();
    assert.deepEqual(n.to_load, []);
    assert.deepEqual(n.loaded.map((x: any) => [x.barcode, x.qty, x.swapped_from]).sort(),
      [[f.barcode, 1, older.barcode], [older.barcode, 3, null]].sort());
    assert.equal((await scan(dn, (await t.stockedItem(5)).barcode)).status, 400, 'a different item is never a swap');
  });
});

describe('scanning a Delivery Note (R29a, R36)', () => {
  it('each scan is one unit, up to what the note lists', async () => {
    const { f, dn } = await handedOff(3);
    const r = await scan(dn, f.barcode, 2);
    assert.deepEqual([r.status, r.body.scanned, r.body.planned, r.body.box], [200, 2, 3, f.barcode]);
    assert.equal((await scan(dn, f.barcode)).status, 200, 'the last one');
    const over = await scan(dn, f.barcode);
    assert.equal(over.status, 400);
    assert.match(over.body.error, /already scanned/);
  });

  it('refuses unknown barcodes, items not on the note, expired batches and old per-unit labels', async () => {
    const { f, dn } = await handedOff(2);
    assert.equal((await scan(dn, '99999999')).status, 404);
    const other = await scan(dn, (await t.stockedItem(5)).barcode);
    assert.equal(other.status, 400);
    assert.match(other.body.error, /is not on this load/);
    const [old] = await t.boxCodes(f.barcode);
    const oldLabel = await scan(dn, old);
    assert.equal(oldLabel.status, 409);
    assert.match(oldLabel.body.error, /old label/);
    await t.sql('UPDATE batch SET expiry_month = $2::date WHERE id = $1', [f.batchId, `${month(-1)}-01`]);
    const expired = await scan(dn, f.barcode);
    assert.equal(expired.status, 400);
    assert.match(expired.body.error, /expired/);
  });

  it('two agents scanning two notes of the same batch at once never take the same unit', async () => {
    const f = await t.stockedItem(4);
    const { storeId } = await t.makeStore();
    const dns = [];
    for (const u of [rep, rep2]) {
      const o = await t.placeOrder(u.token, storeId, [{ sku_id: f.skuId, qty: 2 }]);
      dns.push((await t.post(`/orders/${o.orderId}/delivery-note`, u.token)).body.id);
    }
    const all = await Promise.all([[dns[0], agent], [dns[1], agent2], [dns[0], agent], [dns[1], agent2]]
      .map(([dn, a]: any) => t.post(`/loads/${dn}/scan`, a.token, { barcode: f.barcode })));
    assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200]);
    const n = await t.sql("SELECT count(*)::int AS n FROM box WHERE batch_id = $1 AND status = 'ON_TRUCK'", [f.batchId]);
    assert.equal(n[0].n, 4);
  });

  it('a mis-scan can be undone', async () => {
    const { f, dn } = await handedOff(2);
    await scan(dn, f.barcode);
    const sc = (await t.get(`/loads/${dn}`, agent.token)).body.scans[0];
    assert.equal((await t.call('DELETE', `/loads/${dn}/scans/${sc.id}`, { token: agent.token })).status, 200);
    assert.equal((await lines(dn))[0].scanned_qty, 0);
  });
});

describe('the Delivery Agent reduces or removes items, then confirms (R3c)', () => {
  it('reducing releases the stock to everyone at once and takes it off the order; never up, never below what is scanned', async () => {
    const { f, dn, orderId } = await handedOff(5);
    await scan(dn, f.barcode, 2);
    const [line] = await lines(dn);
    const set = (q: number) => t.put(`/loads/${dn}/lines/${line.id}`, agent.token, { planned_qty: q });
    assert.equal((await set(6)).status, 400, 'can only be reduced');
    assert.equal((await set(1)).status, 400, 'below what is scanned');
    assert.equal((await set(3)).status, 200);
    assert.deepEqual([(await stock(f.skuId)).reserved_qty, (await stock(f.skuId)).available_qty], [3, 7], 'two released');
    const o = (await t.get(`/orders/${orderId}`, rep.token)).body;
    assert.deepEqual([o.lines[0].qty_ordered, o.lines[0].qty_cancelled, o.lines[0].open_qty], [3, 0, 3], 'the quantity simply goes down, no history');
  });

  it('confirming needs every line scanned in full; then nothing more can be scanned or changed', async () => {
    const { f, dn } = await handedOff(3);
    await scan(dn, f.barcode, 2);
    const early = await t.post(`/loads/${dn}/confirm`, agent.token);
    assert.equal(early.status, 400);
    assert.match(early.body.error, /not fully scanned/);
    await scan(dn, f.barcode);
    const ok = await t.post(`/loads/${dn}/confirm`, agent.token);
    assert.deepEqual([ok.status, ok.body.status], [200, 'LOADED']);
    assert.equal((await scan(dn, f.barcode)).status, 400, 'loaded: no more scans');
    assert.equal((await t.post(`/loads/${dn}/confirm`, agent.token)).status, 400);
  });

  it('removing every item closes the note with nothing to invoice; the order ends', async () => {
    const { f, dn, orderId } = await handedOff(2);
    const [line] = await lines(dn);
    assert.equal((await t.put(`/loads/${dn}/lines/${line.id}`, agent.token, { planned_qty: 0 })).status, 200);
    assert.equal((await t.post(`/loads/${dn}/confirm`, agent.token)).body.status, 'CANCELLED');
    assert.equal((await t.get(`/orders/${orderId}`, rep.token)).body.status, 'CANCELLED');
    assert.equal((await stock(f.skuId)).reserved_qty, 0);
  });
});

describe('the rep generates the invoice (R3d, R17)', () => {
  it('one invoice for exactly what was loaded: stock leaves, the reservation ends, the order is invoiced', async () => {
    const { f, dn, orderId, storeId } = await handedOff(4, 10);
    assert.equal((await t.post(`/loads/${dn}/invoice`, rep.token)).status, 409, 'not before the agent confirms');
    await scan(dn, f.barcode, 3);
    const [line] = await lines(dn);
    await t.put(`/loads/${dn}/lines/${line.id}`, agent.token, { planned_qty: 3 });
    await t.post(`/loads/${dn}/confirm`, agent.token);
    assert.equal((await t.post(`/loads/${dn}/invoice`, agent.token)).status, 403, 'the agent does not invoice');
    assert.equal((await t.post(`/loads/${dn}/invoice`, rep2.token)).status, 404, "nor another rep");
    const r = await t.post(`/loads/${dn}/invoice`, rep.token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.invoices.length, 1);
    const inv = r.body.invoices[0];
    assert.match(inv.invoice_no, new RegExp(`^VA/${currentFy()}/\\d{5}$`));
    assert.equal(inv.total, 3 * 1950);
    const s = await stock(f.skuId);
    assert.deepEqual([s.physical_qty, s.reserved_qty, s.available_qty], [7, 0, 7]);
    assert.equal((await t.get(`/orders/${orderId}`, rep.token)).body.status, 'CLOSED');
    assert.equal((await t.post(`/loads/${dn}/invoice`, rep.token)).status, 409, 'once');
    const v = (await t.get(`/invoices/${inv.id}`, rep.token)).body;
    assert.deepEqual([v.lines.length, v.lines[0].qty, v.vehicle_no], [1, 3, '']);
    assert.deepEqual([v.lines[0].packaging, v.lines[0].pack], ['BOX', '12 JAR'], 'both units are kept on the invoice (rule 18)');
    const units = await t.sql("SELECT count(*)::int AS n FROM box WHERE batch_id = $1 AND status = 'OUT'", [f.batchId]);
    assert.equal(units[0].n, 3);
    await t.sql("UPDATE store SET name = 'RENAMED' WHERE id = $1", [storeId]);
    assert.notEqual((await t.get(`/invoices/${inv.id}`, rep.token)).body.store_name, 'RENAMED', 'the invoice keeps the store as invoiced');
    assert.equal((await t.get('/integrity', t.adminToken)).body.length, 0);
  });

  it('a customer with several orders gets several invoices; a rep sees only their own orders\' invoices', async () => {
    const f = await t.stockedItem(10);
    const { storeId } = await t.makeStore();
    const inv: any[] = [];
    for (const u of [rep, rep]) {
      const o = await t.placeOrder(u.token, storeId, [{ sku_id: f.skuId, qty: 1 }]);
      inv.push((await t.deliver(u.token, agent.token, o.orderId, { [f.barcode]: 1 })).invoice);
    }
    assert.notEqual(inv[0].id, inv[1].id);
    const listed = (await t.get('/invoices', rep.token)).body.map((v: any) => v.id);
    assert.ok(inv.every((v) => listed.includes(v.id)));
    assert.ok(!(await t.get('/invoices', rep2.token)).body.some((v: any) => inv.some((x) => x.id === v.id)));
    assert.equal((await t.get(`/invoices/${inv[0].id}`, rep2.token)).status, 404);
    assert.equal((await t.get('/invoices', agent.token)).status, 403, 'Delivery Agents have no invoices');
    assert.equal((await t.get(`/invoices/${inv[0].id}`, admin.token)).status, 200);
  });
});
