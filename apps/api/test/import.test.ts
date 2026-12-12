import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { currentFy, month, startTestApp, type TestApp } from './helpers.js';

let t: TestApp;
before(async () => { t = await startTestApp(); });
after(async () => { await t.close(); });

const STORES = 'district,area,name,address,place,pin,mobile,gstin,rate_tier,distance';
const ITEMS = 'manufacturer,item,unit,content,group,min_stock,mrp,r1,r2,r3';
const OPENING = 'manufacturer,item,mrp,expiry,qty,cost_per_box';
const count = async (table: string) => (await t.sql(`SELECT count(*)::int AS n FROM ${table}`))[0].n;

describe('store import', () => {
  it('creates districts, areas and stores, in capitals', async () => {
    const r = await t.csv('/import/stores', t.adminToken, [STORES,
      'Krishnagiri,Kuppam,Meenakshi Store,,Kuppam,,9393434356,,1,FAR',
      'Krishnagiri,Hosur,Babu Agencies,,Hosur,635109,9788615679 9345269668,,2,near',
      'Salem,Attur,Jai Matha,,Attur,,,,3,NEAR'].join('\n'));
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { rows: 3, created: 3, skipped_existing: 0 });
    const s = (await t.get('/stores?q=babu', t.adminToken)).body[0];
    assert.equal(s.district, 'KRISHNAGIRI');
    assert.equal(s.area, 'HOSUR');
    assert.equal(s.distance, 'NEAR');
    assert.equal(s.rate_tier, 2);
    assert.equal(await count('district'), 2);
  });

  it('skips stores that already exist in the same area', async () => {
    const r = await t.csv('/import/stores', t.adminToken, [STORES, 'Krishnagiri,Kuppam,Meenakshi Store,,,,,,1,FAR', 'Krishnagiri,Hosur,Meenakshi Store,,,,,,1,FAR'].join('\n'));
    assert.deepEqual(r.body, { rows: 2, created: 1, skipped_existing: 1 });
  });

  it('is all-or-nothing: one bad row imports nothing and every problem is listed', async () => {
    const before = await count('store');
    const districts = await count('district');
    const r = await t.csv('/import/stores', t.adminToken, [STORES,
      'Erode,Erode,Good Store,,,,,,1,NEAR',
      'Erode,Erode,Bad Tier,,,,,,5,NEAR',
      'Erode,Erode,Bad Distance,,,,,,1,MIDDLE',
      ',Erode,No District,,,,,,1,NEAR',
      'Erode,Erode,Bad Pin,,,63601,,,1,NEAR'].join('\n'));
    assert.equal(r.status, 400);
    assert.equal(r.body.details.length, 4);
    assert.match(r.body.details[0], /^Row 3: rate_tier/);
    assert.equal(await count('store'), before);
    assert.equal(await count('district'), districts, 'the ERODE district created for row 2 was rolled back too');
  });

  it('accepts headers in any case and a byte-order mark (Excel CSV)', async () => {
    const r = await t.csv('/import/stores', t.adminToken, '﻿' + STORES.toUpperCase().replace(/_/g, ' ') + '\nTheni,Theni,Excel Store,,,,,,1,NEAR\n');
    assert.equal(r.status, 200);
    assert.equal(r.body.created, 1);
  });

  it('rejects files with missing columns, no rows, or an unknown type', async () => {
    assert.match((await t.csv('/import/stores', t.adminToken, 'district,area,name\nA,B,C')).body.error, /Missing columns: address/);
    assert.match((await t.csv('/import/stores', t.adminToken, STORES + '\n')).body.error, /no data rows/);
    assert.equal((await t.csv('/import/nonsense', t.adminToken, 'a\n1')).status, 404);
    assert.equal((await t.csv('/import/stores', t.adminToken, '')).status, 400);
  });
});

describe('item and price-list import', () => {
  it('creates manufacturers, items and MRPs with rates', async () => {
    const r = await t.csv('/import/items', t.adminToken, [ITEMS,
      '11 Kamco,10 Smiley box,BOX,12 BOX,,,300,"2,533","2,484","2,484"',
      '11 Kamco,1 Gulkand pkt,BOX,60 PAK,,,50,2187,2145,2145',
      '11 Kamco,1 Gulkand pkt,BOX,60 PAK,,,60,2157,2115,2115',
      'Zudio,Chow mein Bag,bag,120 p.c,,25,5,470,460,460',
      'Zudio,No Rates Yet,BAG,120 P.C,,,5,,,'].join('\n'));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body, { rows: 5, new_items: 4, new_mrps: 5, rates_set: 4 });
    const [smiley] = await t.sql("SELECT s.mrp, s.r1, s.r2, s.r3, i.content, m.name AS mfr FROM sku s JOIN item i ON i.id = s.item_id JOIN manufacturer m ON m.id = i.manufacturer_id WHERE i.name = '10 Smiley box'");
    assert.deepEqual(smiley, { mrp: 300, r1: 2533, r2: 2484, r3: 2484, content: '12 BOX', mfr: '11 KAMCO' });
    const [bag] = await t.sql("SELECT unit, content, min_stock FROM item WHERE name = 'Chow mein Bag'");
    assert.deepEqual(bag, { unit: 'BAG', content: '120 P.C', min_stock: 25 });
    assert.ok((await t.get('/rates?pending=true', t.adminToken)).body.some((s: any) => s.item === 'No Rates Yet'));
  });

  it('accepts Indian-grouped numbers and ₹ signs', async () => {
    const r = await t.csv('/import/items', t.adminToken, [ITEMS, 'Big Co,Big Box,BOX,1 BOX,,,"1,000","₹ 1,23,456.50","1,23,000","1,00,000"'].join('\n'));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const [s] = await t.sql("SELECT s.mrp, s.r1, s.r2, s.r3 FROM sku s JOIN item i ON i.id = s.item_id WHERE i.name = 'Big Box'");
    assert.deepEqual(s, { mrp: 1000, r1: 123456.5, r2: 123000, r3: 100000 });
  });

  it('updates rates and pack on re-import instead of duplicating', async () => {
    const items = await count('item');
    const r = await t.csv('/import/items', t.adminToken, [ITEMS, '11 Kamco,10 Smiley box,BOX,24 BOX,,,300,2600,2500,2500'].join('\n'));
    assert.deepEqual(r.body, { rows: 1, new_items: 0, new_mrps: 0, rates_set: 1 });
    assert.equal(await count('item'), items);
    const [s] = await t.sql("SELECT s.r1, i.content FROM sku s JOIN item i ON i.id = s.item_id WHERE i.name = '10 Smiley box'");
    assert.deepEqual(s, { r1: 2600, content: '24 BOX' });
  });

  it('keeps an item\'s group when the re-imported row leaves the group blank', async () => {
    await t.sql("UPDATE item SET item_group = 'Smiley' WHERE name = '10 Smiley box'");
    await t.csv('/import/items', t.adminToken, [ITEMS, '11 Kamco,10 Smiley box,BOX,24 BOX,,,300,2600,2500,2500'].join('\n'));
    assert.deepEqual(await t.sql("SELECT item_group FROM item WHERE name = '10 Smiley box'"), [{ item_group: 'Smiley' }]);
    await t.csv('/import/items', t.adminToken, [ITEMS, '11 Kamco,10 Smiley box,BOX,24 BOX,Smiley Box,,300,2600,2500,2500'].join('\n'));
    assert.deepEqual(await t.sql("SELECT item_group FROM item WHERE name = '10 Smiley box'"), [{ item_group: 'Smiley Box' }]);
  });

  it('rejects non-numbers, rates out of order and incomplete rates, importing nothing', async () => {
    const before = await count('item');
    const r = await t.csv('/import/items', t.adminToken, [ITEMS,
      'Neo,Ok Item,BOX,1 BOX,,,10,100,90,80',
      'Neo,Letters,BOX,1 BOX,,,10,12a,10,10',
      'Neo,Exponent,BOX,1 BOX,,,10,1e3,10,10',
      'Neo,Three Decimals,BOX,1 BOX,,,10,"1,470.555",460,460',
      'Neo,Negative,BOX,1 BOX,,,-5,100,90,80',
      'Neo,Out Of Order,BOX,1 BOX,,,10,460,470,460',
      'Neo,R3 High,BOX,1 BOX,,,10,500,400,450',
      'Neo,Partial,BOX,1 BOX,,,10,500,,',
      'Neo,Rates No Mrp,BOX,1 BOX,,,,500,400,300',
      'Neo,Bad Min,BOX,1 BOX,,2.5,10,,,'].join('\n'));
    assert.equal(r.status, 400);
    assert.deepEqual(r.body.details.map((d: string) => d.split(':')[0]),
      ['Row 3', 'Row 4', 'Row 5', 'Row 6', 'Row 7', 'Row 8', 'Row 9', 'Row 10', 'Row 11']);
    assert.match(r.body.details[4], /R1 \(460\) must be at least R2 \(470\)/);
    assert.match(r.body.details[5], /R2 \(400\) must be at least R3 \(450\)/);
    assert.equal(await count('item'), before);
    assert.equal((await t.sql("SELECT count(*)::int AS n FROM manufacturer WHERE name = 'NEO'"))[0].n, 0);
  });
});

describe('opening stock import', () => {
  it('needs items to exist first', async () => {
    const r = await t.csv('/import/opening-stock', t.adminToken, [OPENING, 'Nobody,Nothing,10,06/2030,5,'].join('\n'));
    assert.equal(r.status, 400);
    assert.match(r.body.details[0], /not found — import items first/);
  });

  it('creates one opening receipt with a batch and barcode per row', async () => {
    const [y, m] = month(14).split('-');
    const r = await t.csv('/import/opening-stock', t.adminToken, [OPENING,
      `11 Kamco,10 smiley BOX,300,${m}/${y},40,"1,950"`,
      `11 KAMCO,1 Gulkand pkt,50,${y}-${m},12,`,
      `Zudio,Chow mein Bag,5,${m}/${y.slice(2)},100,410.5`].join('\n'));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.receipt_no, `VA/OPEN/${currentFy()}/00001`);
    assert.equal(r.body.batches, 3);
    assert.equal(r.body.boxes, 152);
    const rows = await t.sql("SELECT b.expiry_month::text AS e, b.sellable_qty, b.cost_per_box, l.reason FROM batch b JOIN stock_ledger l ON l.batch_id = b.id WHERE b.receipt_id = $1 ORDER BY b.id", [r.body.receipt_id]);
    assert.deepEqual(rows, [
      { e: `${y}-${m}-01`, sellable_qty: 40, cost_per_box: 1950, reason: 'OPENING' },
      { e: `${y}-${m}-01`, sellable_qty: 12, cost_per_box: null, reason: 'OPENING' },
      { e: `${y}-${m}-01`, sellable_qty: 100, cost_per_box: 410.5, reason: 'OPENING' },
    ]);
  });

  it('rejects bad expiry, quantity and cost values', async () => {
    const r = await t.csv('/import/opening-stock', t.adminToken, [OPENING,
      '11 Kamco,10 Smiley box,300,13/2030,5,',
      '11 Kamco,10 Smiley box,300,June 2030,5,',
      '11 Kamco,10 Smiley box,300,06/2030,0,',
      '11 Kamco,10 Smiley box,300,06/2030,2.5,',
      '11 Kamco,10 Smiley box,300,06/2030,5,abc',
      '11 Kamco,10 Smiley box,300,01/2020,5,'].join('\n'));
    assert.equal(r.status, 400);
    assert.equal(r.body.details?.length ?? 1, 5, JSON.stringify(r.body));
    assert.equal((await t.sql("SELECT count(*)::int AS n FROM receipt WHERE is_opening"))[0].n, 1, 'no second opening receipt');
  });

  it('refuses already-expired opening stock', async () => {
    const r = await t.csv('/import/opening-stock', t.adminToken, [OPENING, '11 Kamco,10 Smiley box,300,01/2020,5,'].join('\n'));
    assert.equal(r.status, 400);
    assert.match(r.body.error, /already passed/);
  });

  it('records each import in the activity log', async () => {
    const rows = await t.sql("SELECT entity, details->>'rows' AS rows FROM audit_log WHERE action = 'IMPORT' ORDER BY id");
    assert.deepEqual(rows.map((r) => r.entity), ['stores', 'stores', 'stores', 'items', 'items', 'items', 'items', 'items', 'opening-stock']);
  });
});
