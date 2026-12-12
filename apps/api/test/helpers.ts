import bcrypt from 'bcryptjs';
import pg from 'pg';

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

  /** Receives stock for one item; returns the receipt result (batches with barcodes). */
  async function receive(token: string, manufacturerId: number, lines: { item_id: number; mrp: number; expiry: string; qty: number; cost_per_box?: number | null }[]) {
    // Cost is required on every line (R19); tests that don't care about it get 100 a box.
    return post('/receipts', token, { receipt_date: today(), manufacturer_id: manufacturerId, vehicle_no: 'tn29ab1234',
      lines: lines.map((l) => ({ cost_per_box: 100, ...l })) });
  }

  /** Item with one received batch of `qty` boxes at MRP 150, rated, expiring in a year. */
  async function stockedItem(qty = 20) {
    const { manufacturerId, itemId } = await makeItem();
    const r = await receive(adminToken, manufacturerId, [{ item_id: itemId, mrp: 150, expiry: month(12), qty }]);
    const batch = r.body.batches[0];
    await put(`/skus/${batch.sku_id}/rates`, adminToken, { r1: 2000, r2: 1950, r3: 1900 });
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
  async function placeOrder(token: string, storeId: number, lines: { sku_id: number; qty: number }[]) {
    const draft = await post('/orders', token, { store_id: storeId, lines });
    if (draft.status !== 200) throw new Error(`draft: ${JSON.stringify(draft.body)}`);
    const r = await post(`/orders/${draft.body.id}/submit`, token);
    return { ...r, orderId: draft.body.id as number };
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

  /** Scans `qty` boxes of a batch onto a truck, one box per scan; returns the last answer, or the first refusal. */
  async function scanBoxes(loadId: number, token: string, barcode: string, qty = 1) {
    const codes = await boxCodes(barcode);
    let last: Res<any> | undefined;
    for (let n = 0; n < qty; n++) {
      last = await post(`/loads/${loadId}/scan`, token, { barcode: codes[n] ?? `${barcode}-none` });
      if (last.status !== 200) return last;
    }
    return last!;
  }

  /** Return entries given as "qty boxes of batch X" become one entry per delivered box of that batch (R29a). */
  async function boxEntries(entries: any[]) {
    const used = new Set<string>();
    const out: any[] = [];
    for (const e of entries) {
      if (!e.barcode) { out.push(e); continue; }
      const codes = (await boxCodes(e.barcode, 'OUT')).filter((c) => !used.has(c));
      if (codes.length === 0) { out.push(e); continue; }   // not a batch barcode: keep as typed
      for (let n = 0; n < e.qty; n++) {
        const code = codes[n] ?? `${e.barcode}-none`;
        used.add(code);
        out.push({ ...e, barcode: code, qty: 1 });
      }
    }
    return out;
  }

  return { app, pool, call, get, post, put, csv, login, adminToken, makeUser, makeItem, receive, stockedItem, makeStore, placeOrder, sql, unique, close,
           changeStock, boxCodes, scanBoxes, boxEntries };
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
