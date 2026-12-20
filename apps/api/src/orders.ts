import type pg from 'pg';
import { HttpError, audit, nextNumber, one, rows, todayIst } from './db.js';

/**
 * Orders and reservations. Rule numbers (R#) refer to docs/business-rules.md.
 *
 * Concurrency: every function that changes reservations or physical stock first locks the
 * affected SKU rows (lockSkus) inside the caller's transaction, so availability checks and
 * writes can't interleave. Two people can never promise the same last box.
 */

export interface LineInput { sku_id: number; qty: number }

/** Locks SKU rows in id order (avoids deadlocks) and returns physical/reserved/available + rates. */
export async function lockSkus(c: pg.PoolClient, skuIds: number[]) {
  const ids = [...new Set(skuIds)].sort((a, b) => a - b);
  if (ids.length === 0) return new Map<number, SkuState>();
  await c.query('SELECT id FROM sku WHERE id = ANY($1) ORDER BY id FOR UPDATE', [ids]);
  const list = await rows<SkuState>(c, `
    SELECT s.id, s.mrp, s.r1, s.r2, s.r3, i.name AS item, i.active AS item_active,
           st.physical_qty, st.reserved_qty, st.physical_qty - st.reserved_qty AS available_qty
      FROM sku s JOIN item i ON i.id = s.item_id JOIN sku_stock st ON st.sku_id = s.id
     WHERE s.id = ANY($1)`, [ids]);
  return new Map(list.map((s) => [s.id, s]));
}

interface SkuState {
  id: number; mrp: number; r1: number | null; r2: number | null; r3: number | null; item: string;
  item_active: boolean; physical_qty: number; reserved_qty: number; available_qty: number;
}

const rateFor = (s: SkuState, tier: number) => (tier === 1 ? s.r1 : tier === 2 ? s.r2 : s.r3);

function cleanLines(lines: LineInput[]): LineInput[] {
  const merged = new Map<number, number>();
  for (const l of lines) {
    if (!Number.isInteger(l.qty) || l.qty < 0) throw new HttpError(400, 'Quantities must be whole numbers');
    merged.set(l.sku_id, (merged.get(l.sku_id) ?? 0) + l.qty);
  }
  return [...merged].map(([sku_id, qty]) => ({ sku_id, qty }));
}

export interface ShortLine { sku_id: number; item: string; mrp: number; wanted: number; available: number; reason: string }

/** Throws a 409 listing every short line (R2: all-or-nothing). */
function rejectShort(short: ShortLine[]) {
  if (short.length) {
    throw new HttpError(409, `${short.length} line(s) can't be reserved; nothing was reserved`, short);
  }
}

/** Load-related facts about an order's lines: open qty, qty planned on open loads, ever on a load. */
async function lineState(c: pg.PoolClient, orderId: number) {
  return rows(c, `
    SELECT l.id, l.sku_id, l.qty_ordered, l.qty_invoiced, l.qty_cancelled, l.rate_locked, l.rate_tier,
           l.qty_ordered - l.qty_invoiced - l.qty_cancelled AS open_qty,
           coalesce((SELECT sum(ll.planned_qty) FROM load_line ll WHERE ll.order_line_id = l.id AND ll.load_open), 0)::int AS on_open_load,
           EXISTS (SELECT 1 FROM load_line ll JOIN load ld ON ld.id = ll.load_id
                    WHERE ll.order_line_id = l.id AND ld.status <> 'CANCELLED') AS ever_loaded
      FROM order_line l WHERE l.order_id = $1 ORDER BY l.id`, [orderId]);
}

/** Lock and load an order, checking the caller may act on it. */
export async function lockOrder(c: pg.PoolClient, orderId: number, user: { id: number }, manageAll: boolean) {
  const o = await one(c, `SELECT o.*, s.rate_tier, s.active AS store_active FROM sales_order o JOIN store s ON s.id = o.store_id
                           WHERE o.id = $1 FOR UPDATE OF o`, [orderId]);
  if (!o || (!manageAll && o.rep_id !== user.id)) throw new HttpError(404, 'Order not found');
  return o;
}

/** Replaces a draft's lines. Drafts reserve nothing (R2). */
export async function setDraftLines(c: pg.PoolClient, orderId: number, input: LineInput[]) {
  const lines = cleanLines(input).filter((l) => l.qty > 0);
  await c.query('DELETE FROM order_line WHERE order_id = $1', [orderId]);
  for (const l of lines) {
    await c.query('INSERT INTO order_line (order_id, sku_id, qty_ordered) VALUES ($1, $2, $3)', [orderId, l.sku_id, l.qty]);
  }
}

/**
 * Submits a draft: checks every line against available stock and reserves all of them in one
 * transaction, or none (R1, R2). Locks each line's price at the store's rate tier (R21).
 */
export async function submitOrder(c: pg.PoolClient, order: any, userId: number) {
  if (order.status !== 'DRAFT') throw new HttpError(400, 'Only drafts can be submitted');
  if (!order.store_active) throw new HttpError(400, 'This store is inactive');
  const lines = await rows(c, 'SELECT id, sku_id, qty_ordered FROM order_line WHERE order_id = $1', [order.id]);
  if (lines.length === 0) throw new HttpError(400, 'Add at least one item');
  const skus = await lockSkus(c, lines.map((l) => l.sku_id));
  const short: ShortLine[] = [];
  for (const l of lines) {
    const s = skus.get(l.sku_id)!;
    const rate = rateFor(s, order.rate_tier);
    const reason = !s.item_active ? 'item is inactive' : rate === null ? 'rates not set yet'
      : l.qty_ordered > s.available_qty ? 'not enough stock' : '';
    if (reason) short.push({ sku_id: s.id, item: s.item, mrp: s.mrp, wanted: l.qty_ordered, available: Math.max(0, s.available_qty), reason });
  }
  rejectShort(short);
  for (const l of lines) {
    const rate = rateFor(skus.get(l.sku_id)!, order.rate_tier);
    await c.query('UPDATE order_line SET rate_tier = $2, rate_locked = $3 WHERE id = $1', [l.id, order.rate_tier, rate]);
  }
  const today = await todayIst(c);
  const orderNo = await nextNumber(c, 'ORD', today);
  await c.query("UPDATE sales_order SET status = 'SUBMITTED', submitted_at = now(), order_no = $2 WHERE id = $1", [order.id, orderNo]);
  await audit(c, userId, 'SUBMIT', 'order', order.id, { order_no: orderNo, lines: lines.length });
  return orderNo;
}

/**
 * Changes a submitted order's open (not yet invoiced) quantities. `input` is the wanted open
 * quantity per SKU; SKUs left out go to 0. All-or-nothing against available stock, like a submit
 * (R13). Can't go below what is already planned on an open truck load.
 */
export async function editSubmittedOrder(c: pg.PoolClient, order: any, input: LineInput[], userId: number) {
  if (order.status !== 'SUBMITTED') throw new HttpError(400, 'Only submitted orders can be changed this way');
  const wanted = new Map(cleanLines(input).map((l) => [l.sku_id, l.qty]));
  const current = await lineState(c, order.id);
  const bySku = new Map(current.map((l) => [l.sku_id, l]));
  const skus = await lockSkus(c, [...new Set([...wanted.keys(), ...bySku.keys()])]);

  const short: ShortLine[] = [];
  const changes: { sku_id: number; delta: number; line?: any }[] = [];
  for (const skuId of new Set([...wanted.keys(), ...bySku.keys()])) {
    const line = bySku.get(skuId);
    const now = line?.open_qty ?? 0;
    const want = wanted.get(skuId) ?? 0;
    const s = skus.get(skuId)!;
    if (want === now) continue;
    if (line && want < line.on_open_load) {
      short.push({ sku_id: skuId, item: s.item, mrp: s.mrp, wanted: want, available: line.on_open_load,
        reason: `${line.on_open_load} already on a truck load; remove them from the load first` });
      continue;
    }
    const delta = want - now;
    if (delta > 0) {
      const rate = line ? line.rate_locked : rateFor(s, order.rate_tier);
      const reason = rate === null ? 'rates not set yet' : !s.item_active ? 'item is inactive' : delta > s.available_qty ? 'not enough stock' : '';
      if (reason) {
        short.push({ sku_id: skuId, item: s.item, mrp: s.mrp, wanted: want, available: now + Math.max(0, s.available_qty), reason });
        continue;
      }
    }
    changes.push({ sku_id: skuId, delta, line });
  }
  rejectShort(short);

  for (const ch of changes) {
    if (!ch.line) {
      const rate = rateFor(skus.get(ch.sku_id)!, order.rate_tier);
      await c.query('INSERT INTO order_line (order_id, sku_id, qty_ordered, rate_tier, rate_locked) VALUES ($1, $2, $3, $4, $5)',
        [order.id, ch.sku_id, ch.delta, order.rate_tier, rate]);
    } else if (ch.delta > 0) {
      // More of an existing line: same locked price.
      await c.query('UPDATE order_line SET qty_ordered = qty_ordered + $2 WHERE id = $1', [ch.line.id, ch.delta]);
    } else if (ch.line.qty_ordered + ch.delta === 0) {
      await c.query('DELETE FROM order_line WHERE id = $1', [ch.line.id]);   // taken off the order
    } else {
      // A change simply changes the quantity: no history is kept (product owner, Dec 2026 — keep it simple).
      await c.query('UPDATE order_line SET qty_ordered = qty_ordered + $2 WHERE id = $1', [ch.line.id, ch.delta]);
    }
  }
  await refreshOrderStatus(c, order.id);
  await audit(c, userId, 'EDIT', 'order', order.id, { lines: input });
}

/** Cancels everything still open on an order. Refused while any of it is on an open load. */
export async function cancelOrder(c: pg.PoolClient, order: any, userId: number) {
  if (order.status === 'DRAFT') {
    await c.query("UPDATE sales_order SET status = 'CANCELLED' WHERE id = $1", [order.id]);
  } else if (order.status === 'SUBMITTED') {
    const lines = await lineState(c, order.id);
    if (lines.some((l) => l.on_open_load > 0)) throw new HttpError(400, 'Part of this order is on a truck load; remove it from the load first');
    await lockSkus(c, lines.map((l) => l.sku_id));
    await c.query('UPDATE order_line SET qty_cancelled = qty_ordered - qty_invoiced WHERE order_id = $1', [order.id]);
    await refreshOrderStatus(c, order.id);
  } else {
    throw new HttpError(400, 'This order is already closed');
  }
  await audit(c, userId, 'CANCEL', 'order', order.id);
}

/** True when a rep may still change their own submitted order: nothing on any load yet (R13, design A2). */
export async function repMayChange(c: pg.PoolClient, orderId: number) {
  return !(await lineState(c, orderId)).some((l) => l.ever_loaded);
}

/** SUBMITTED → CLOSED (something invoiced) or CANCELLED (nothing invoiced) once nothing is open. */
export async function refreshOrderStatus(c: pg.PoolClient, orderId: number) {
  const s = await one(c, `SELECT coalesce(sum(qty_ordered - qty_invoiced - qty_cancelled), 0)::int AS open,
                                 coalesce(sum(qty_invoiced), 0)::int AS invoiced
                            FROM order_line WHERE order_id = $1`, [orderId]);
  if (s.open === 0) {
    await c.query(`UPDATE sales_order SET status = $2, closed_at = now() WHERE id = $1 AND status = 'SUBMITTED'`,
      [orderId, s.invoiced > 0 ? 'CLOSED' : 'CANCELLED']);
  }
}

/**
 * R14 / R31: if physical stock of a SKU falls below what is reserved (damage, count correction,
 * expiry), cut the newest submitted orders until reservations fit. Lines already planned on an
 * open truck load are not cut below the planned quantity. The rep and all admins are notified.
 */
export async function reconcileReservations(c: pg.PoolClient, skuIds: number[], actorId: number | null) {
  const skus = await lockSkus(c, skuIds);
  const cuts: { order_id: number; order_no: string; rep_id: number; item: string; mrp: number; qty: number }[] = [];
  for (const s of skus.values()) {
    let excess = s.reserved_qty - s.physical_qty;
    if (excess <= 0) continue;
    const lines = await rows(c, `
      SELECT l.id, l.order_id, o.order_no, o.rep_id,
             l.qty_ordered - l.qty_invoiced - l.qty_cancelled
               - coalesce((SELECT sum(ll.planned_qty) FROM load_line ll WHERE ll.order_line_id = l.id AND ll.load_open), 0)::int AS cuttable
        FROM order_line l JOIN sales_order o ON o.id = l.order_id
       WHERE l.sku_id = $1 AND o.status = 'SUBMITTED'
       ORDER BY o.submitted_at DESC, o.id DESC`, [s.id]);
    for (const l of lines) {
      if (excess <= 0) break;
      const cut = Math.min(excess, l.cuttable);
      if (cut <= 0) continue;
      await c.query('UPDATE order_line SET qty_cancelled = qty_cancelled + $2, auto_reduced = auto_reduced + $2 WHERE id = $1', [l.id, cut]);
      excess -= cut;
      cuts.push({ order_id: l.order_id, order_no: l.order_no, rep_id: l.rep_id, item: s.item, mrp: s.mrp, qty: cut });
    }
  }
  if (cuts.length === 0) return cuts;

  const admins = (await rows(c, "SELECT id FROM app_user WHERE active AND role IN ('SUPER_ADMIN', 'ADMIN')")).map((u) => u.id);
  for (const cut of cuts) {
    await refreshOrderStatus(c, cut.order_id);
    const message = `Order ${cut.order_no}: ${cut.item} (MRP ${cut.mrp}) reduced by ${cut.qty} unit(s) because stock went down.`;
    for (const userId of new Set([cut.rep_id, ...admins])) {
      await c.query('INSERT INTO notification (user_id, message, order_id) VALUES ($1, $2, $3)', [userId, message, cut.order_id]);
    }
    await audit(c, actorId ?? cut.rep_id, 'AUTO_REDUCE', 'order', cut.order_id, cut);
  }
  return cuts;
}

/** SKUs whose reservations exceed sellable stock (e.g. after batches expire overnight). */
export async function overReservedSkus(c: pg.PoolClient | pg.Pool): Promise<number[]> {
  return (await rows(c, 'SELECT sku_id FROM sku_stock WHERE reserved_qty > physical_qty')).map((r) => r.sku_id);
}
