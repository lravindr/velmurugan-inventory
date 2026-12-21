import bcrypt from 'bcryptjs';
import pg from 'pg';
import assert from 'node:assert/strict';

// Tests never touch the real "vinv" database: each test file gets a fresh copy of this one.
const TEST_DB = 'vinv_test';
process.env.DATABASE_URL = `postgres:///${TEST_DB}`;

export const ADMIN = { username: 'superadmin', password: 'admin123' };

export interface Res<T = any> { status: number; body: T; headers: Record<string, any> }

type CallOpts = { token?: string; body?: unknown; csv?: string; cookie?: string };

/** Fresh database + in-process API (no network port) for one test file. */
export async function startTestApp() {
  const admin = new pg.Client({ connectionString: 'postgres:///postgres' });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEST_DB} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${TEST_DB}`);
  await admin.end();

  // Imported only now, so db.ts picks up DATABASE_URL above.
  const { pool } = await import('../src/db.js');
  const { runMigrations } = await import('../src/migrations.js');
  const { buildApp } = await import('../src/app.js');
  const { tx } = await import('../src/db.js');
  const { moveStock } = await import('../src/routes/stock.js');
  const { reconcileReservations } = await import('../src/orders.js');
  await runMigrations(pool);
  await pool.query(
    `INSERT INTO app_user (full_name, username, password_hash, role) VALUES ('Management', $1, $2, 'SUPER_ADMIN')`,
    [ADMIN.username, bcrypt.hashSync(ADMIN.password, 4)]);
  const app = await buildApp({ logger: false });

  async function call<T = any>(method: string, url: string, o: CallOpts = {}): Promise<Res<T>> {
    const headers: Record<string, string> = {};
    if (o.token) headers.authorization = `Bearer ${o.token}`;
    if (o.cookie) headers.cookie = o.cookie;
    if (o.csv !== undefined) headers['content-type'] = 'text/csv';
    else if (o.body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.inject({
      method: method as any, url: '/api' + url, headers,
      payload: o.csv ?? (o.body === undefined ? undefined : JSON.stringify(o.body)),
    });
    let body: any;
    try { body = res.json(); } catch { body = res.body; }
    return { status: res.statusCode, body, headers: res.headers };
  }

  const get = <T = any>(url: string, token: string) => call<T>('GET', url, { token });
  const post = <T = any>(url: string, token: string, body: unknown = {}) => call<T>('POST', url, { token, body });
  const put = <T = any>(url: string, token: string, body: unknown) => call<T>('PUT', url, { token, body });
  const csv = <T = any>(url: string, token: string, text: string) => call<T>('POST', url, { token, csv: text });

  async function login(username: string, password: string): Promise<string> {
    const r = await call('POST', '/auth/login', { body: { username, password, mobile: true } });
    if (r.status !== 200) throw new Error(`login ${username} failed: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.token;
  }

  const adminToken = await login(ADMIN.username, ADMIN.password);
  let seq = 0;
  const unique = (prefix: string) => `${prefix}${++seq}`;

  /** Creates a user through the API and signs them in. */
  async function makeUser(kind: 'ADMIN' | 'REP' | 'RECEIVING' | 'DELIVERY' | 'SUPER_ADMIN') {
    const username = unique(kind.toLowerCase());
    const password = 'secret123';
    const body = {
      ADMIN: { role: 'ADMIN' },
      SUPER_ADMIN: { role: 'SUPER_ADMIN' },
      RECEIVING: { role: 'RECEIVING_AGENT' },
      DELIVERY: { role: 'DELIVERY_AGENT' },
      REP: { role: 'SALES_REP', phone: String(9000000000 + seq) },
    }[kind];
    const r = await post('/users', adminToken, { full_name: username, ...body, username, password });
    if (r.status !== 200) throw new Error(`makeUser ${kind}: ${JSON.stringify(r.body)}`);
    return { id: r.body.id as number, username, password, token: await login(username, password) };
  }

  /** Manufacturer + item, both new. */
  async function makeItem(opts: { minStock?: number | null } = {}) {
    const m = await post('/manufacturers', adminToken, { name: unique('MFR') });
    const i = await post('/items', adminToken, {
      manufacturer_id: m.body.id, name: unique('Item '), content: '12 JAR', item_group: 'Test group', min_stock: opts.minStock ?? null,
    });
    return { manufacturerId: m.body.id as number, itemId: i.body.id as number };
  }

  /** Receives stock for one item; returns the receipt result (batches with barcodes). Every receipt waits on Approvals. */
  async function receive(token: string, manufacturerId: number, lines: { item_id: number; mrp: number; expiry: string; qty: number }[]) {
    return post('/receipts', token, { receipt_date: today(), supplier_invoice_no: 'SUP-1', supplier_invoice_date: today(), manufacturer_id: manufacturerId, vehicle_no: 'tn29ab1234', lines });
  }

  type Rates = { r1: number; r2: number; r3: number };
  /** The Super Admin approves a receipt: `rates[n]` sets line n's R1/R2/R3 (omitted lines keep their current rates). */
  async function approve(requestId: number, rates: (Rates | undefined)[] = []) {
    const lines = rates.map((r, index) => (r ? { index, rates: r } : null)).filter(Boolean);
    const r = await post(`/receipt-requests/${requestId}/approve`, adminToken, { lines });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r;
  }

  /** Receives and approves at once, every line at the same rates (the usual setup for tests about selling). */
  async function receiveApproved(manufacturerId: number, lines: { item_id: number; mrp: number; expiry: string; qty: number }[],
    rates: Rates = { r1: 2000, r2: 1950, r3: 1900 }) {
    const r = await receive(adminToken, manufacturerId, lines);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await approve(r.body.request_id, lines.map(() => rates));
    return r;
  }

  /** Item with one received batch of `qty` boxes at MRP 150, approved at R 2000/1950/1900, expiring in a year. */
  async function stockedItem(qty = 20) {
    const { manufacturerId, itemId } = await makeItem();
    const r = await receiveApproved(manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(12), qty }]);
    const batch = r.body.batches[0];
    return { manufacturerId, itemId, skuId: batch.sku_id as number, batchId: batch.id as number, barcode: batch.barcode as string };
  }

  /** A store in a (new or existing) district, at the given rate tier. */
  async function makeStore(rateTier: 1 | 2 | 3 = 1, district = 'DHARMAPURI') {
    let d = (await sql('SELECT id FROM district WHERE name = $1', [district]))[0];
    if (!d) d = (await post('/districts', adminToken, { name: district })).body;
    let a = (await sql('SELECT id FROM area WHERE district_id = $1 LIMIT 1', [d.id]))[0];
    if (!a) a = (await post('/areas', adminToken, { district_id: d.id, name: district + ' TOWN' })).body;
    const s = await post('/stores', adminToken, { name: unique('Store '), area_id: a.id, rate_tier: rateTier, distance: 'NEAR' });
    return { storeId: s.body.id as number, districtId: d.id as number };
  }

  /** Draft + submit in one go; returns the full API response of the submit. */
  /** A new order with its lines, reserved at once (R2); a refusal (e.g. short stock) comes back as the response. */
  async function placeOrder(token: string, storeId: number, lines: { sku_id: number; qty: number }[]) {
    const r = await post('/orders', token, { store_id: storeId, lines });
    return { ...r, orderId: r.body?.id as number };
  }

  /**
   * An order through to its invoice (R3): the rep generates the Delivery Note, a Delivery Agent scans `scans` (batch
   * barcode → units) and confirms, the rep generates the invoice. Returns the invoice, the Delivery Note id and each response.
   */
  async function deliver(repToken: string, agentToken: string, orderId: number, scans: Record<string, number>) {
    const dn = await post(`/orders/${orderId}/delivery-note`, repToken);
    if (dn.status !== 200) throw new Error(`delivery note: ${JSON.stringify(dn.body)}`);
    for (const [barcode, n] of Object.entries(scans)) {
      const r = await scanBoxes(dn.body.id, agentToken, barcode, n);
      if (r.status !== 200) throw new Error(`scan: ${JSON.stringify(r.body)}`);
    }
    const confirm = await post(`/loads/${dn.body.id}/confirm`, agentToken);
    if (confirm.status !== 200) throw new Error(`confirm: ${JSON.stringify(confirm.body)}`);
    const inv = await post(`/loads/${dn.body.id}/invoice`, repToken);
    if (inv.status !== 200) throw new Error(`invoice: ${JSON.stringify(inv.body)}`);
    return { invoice: inv.body.invoices[0], dnId: dn.body.id as number };
  }

  async function sql<T = any>(text: string, params: unknown[] = []): Promise<T[]> {
    return (await pool.query(text, params)).rows;
  }

  async function close() {
    await app.close();
    await pool.end();
  }

  /**
   * Stock changes outside the app's own flows (there is no manual adjustment screen, R9): moves a batch's sellable
   * boxes by `change` and, when it drops, cuts reservations the way a write-off does (R14). Returns the cuts.
   */
  async function changeStock(batchId: number, change: number) {
    return tx(async (c) => {
      await moveStock(c, { batchId, bucket: 'SELLABLE', qty: change, reason: change > 0 ? 'ADJUSTMENT' : 'WRITE_OFF', note: 'test', userId: 1 });
      // Keep the boxes in step with the batch (R29a): new boxes on top, or the last ones in stock written off.
      if (change > 0) {
        await c.query(`INSERT INTO box (batch_id, seq, code)
                       SELECT b.id, m.top + n, box_code(b.barcode, m.top + n) FROM batch b,
                              (SELECT coalesce(max(seq), 0) AS top FROM box WHERE batch_id = $1) m, generate_series(1, $2::int) n
                        WHERE b.id = $1`, [batchId, change]);
        return [];
      }
      await c.query(`UPDATE box SET status = 'WRITTEN_OFF' WHERE id IN
                       (SELECT id FROM box WHERE batch_id = $1 AND status = 'IN_STOCK' ORDER BY seq DESC LIMIT $2)`, [batchId, -change]);
      const { sku_id } = (await c.query('SELECT sku_id FROM batch WHERE id = $1', [batchId])).rows[0];
      return reconcileReservations(c, [sku_id], 1);
    });
  }

  /** Box label codes of a batch (R29a), by batch barcode: those with `status` first, then the rest, in box order. */
  async function boxCodes(barcode: string, status = 'IN_STOCK') {
    return (await sql(`SELECT x.code FROM box x JOIN batch b ON b.id = x.batch_id WHERE b.barcode = $1
                        ORDER BY (x.status = $2) DESC, x.seq`, [barcode, status])).map((r: any) => r.code as string);
  }

  /** Scans `qty` units of a batch onto a truck: the batch barcode once per unit (R29a); returns the last answer, or the first refusal. */
  async function scanBoxes(loadId: number, token: string, barcode: string, qty = 1) {
    let last: Res<any> | undefined;
    for (let n = 0; n < qty; n++) {
      last = await post(`/loads/${loadId}/scan`, token, { barcode });
      if (last.status !== 200) return last;
    }
    return last!;
  }

  /** Return entries given as "qty units of batch X" become one entry per unit, each the batch barcode (R29a). */
  async function boxEntries(entries: any[]) {
    const out: any[] = [];
    for (const e of entries) {
      const isBatch = e.barcode && (await sql('SELECT 1 FROM batch WHERE barcode = $1', [e.barcode])).length > 0;
      if (!isBatch) { out.push(e); continue; }
      for (let n = 0; n < e.qty; n++) out.push({ ...e, qty: 1 });
    }
    return out;
  }

  return { app, pool, call, get, post, put, csv, login, adminToken, makeUser, makeItem, receive, approve, receiveApproved, stockedItem, makeStore, placeOrder, sql, unique, close,
           changeStock, boxCodes, scanBoxes, boxEntries, deliver };
}

export type TestApp = Awaited<ReturnType<typeof startTestApp>>;

/** Today in IST as YYYY-MM-DD (the API works in IST). */
export function today(): string {
  return new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
}

/** 'YYYY-MM' for the current IST month plus `offset` months. */
export function month(offset: number): string {
  const [y, m] = today().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return d.toISOString().slice(0, 7);
}

/** Current financial year label, e.g. "2026-27". */
export function currentFy(): string {
  const [y, m] = today().split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
