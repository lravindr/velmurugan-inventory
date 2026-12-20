import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError, notFound, one, pool, rows } from '../db.js';
import { can, requireCap, type Cap } from '../auth.js';

/**
 * Fixed reports (R38, design §7). Each returns { columns, rows }; the web page shows the table
 * and exports it to CSV. Access follows the role table: stock reports for staff who see stock,
 * sales/order/dispatch reports for admins, rep reports for reps (their own figures only),
 * cost and margin for admins with cost.view.
 */
type Col = { key: string; label: string; type?: 'int' | 'money' | 'date' | 'datetime' | 'pct' | 'text' };
type Params = z.infer<typeof paramsSchema>;
type Report = {
  title: string; group: string; cap: Cap; params: ('period' | 'district' | 'manufacturer' | 'rep' | 'days' | 'group_by' | 'q')[];
  note?: string;
  run: (p: Params, req: FastifyRequest) => Promise<{ columns: Col[]; rows: any[] }>;
};

const paramsSchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  district_id: z.coerce.number().int().optional(),
  manufacturer_id: z.coerce.number().int().optional(),
  rep_id: z.coerce.number().int().optional(),
  days: z.coerce.number().int().min(1).max(3650).optional(),
  group_by: z.enum(['store', 'item', 'manufacturer', 'district', 'date', 'month']).default('store'),
  q: z.string().trim().optional(),
});

const IST = (col: string) => `(${col} AT TIME ZONE 'Asia/Kolkata')::date`;
const PERIOD = (col: string, i: number) => `($${i}::date IS NULL OR ${col} >= $${i}) AND ($${i + 1}::date IS NULL OR ${col} <= $${i + 1})`;
/** Reps only ever see their own orders (R12); admins may pick a rep. */
const repFilter = (p: Params, req: FastifyRequest) => (can(req, 'orders.manage') ? p.rep_id ?? null : req.user.id);
const SKU_JOINS = 'JOIN item i ON i.id = s.item_id JOIN manufacturer m ON m.id = i.manufacturer_id';
const PACK = `i.unit AS packaging, i.content`;   // the item's two units (rule 18): packaging (BOX) and item pack (60 PAK)

const c = (key: string, label: string, type?: Col['type']): Col => ({ key, label, type });
const ITEM_COLS = [c('company', 'Company'), c('item_group', 'Group'), c('item', 'Item'), c('packaging', 'Packaging'), c('pack', 'Item pack'), c('mrp', 'MRP', 'money')];

export const REPORTS: Record<string, Report> = {
  // ---------- Stock ----------
  'stock-summary': {
    title: 'Stock summary by item + MRP', group: 'Stock', cap: 'reports.stock', params: ['manufacturer'],
    run: async (p) => ({
      columns: [...ITEM_COLS, c('physical_qty', 'Physical', 'int'), c('reserved_qty', 'Reserved', 'int'), c('available_qty', 'Available', 'int'),
        c('expired_qty', 'Expired', 'int')],
      rows: await rows(pool, `
        SELECT m.name AS company, i.item_group, i.name AS item, ${PACK} AS pack, s.mrp, st.physical_qty, st.reserved_qty,
               st.physical_qty - st.reserved_qty AS available_qty, st.expired_qty
          FROM sku s JOIN sku_stock st ON st.sku_id = s.id ${SKU_JOINS}
         WHERE ($1::int IS NULL OR m.id = $1) AND st.physical_qty + st.expired_qty + st.reserved_qty > 0
         ORDER BY m.name, i.name, s.mrp`, [p.manufacturer_id ?? null]),
    }),
  },
  'batch-stock': {
    title: 'Batch-wise stock with expiry', group: 'Stock', cap: 'reports.stock', params: ['manufacturer'],
    run: async (p) => ({
      columns: [...ITEM_COLS, c('barcode', 'Barcode'), c('expiry', 'Expiry'), c('receipt_no', 'Receipt'), c('receipt_date', 'Received', 'date'),
        c('sellable_qty', 'Sellable', 'int'), c('expired', 'Expired')],
      rows: await rows(pool, `
        SELECT m.name AS company, i.item_group, i.name AS item, ${PACK} AS pack, s.mrp, b.barcode, to_char(b.expiry_month, 'MM/YYYY') AS expiry,
               r.receipt_no, r.receipt_date, b.sellable_qty, CASE WHEN batch_is_expired(b.expiry_month) THEN 'Yes' ELSE '' END AS expired
          FROM batch b JOIN receipt r ON r.id = b.receipt_id JOIN sku s ON s.id = b.sku_id ${SKU_JOINS}
         WHERE ($1::int IS NULL OR m.id = $1) AND b.sellable_qty > 0
         ORDER BY m.name, i.name, s.mrp, b.expiry_month`, [p.manufacturer_id ?? null]),
    }),
  },
  'stock-ledger': {
    title: 'Stock ledger', group: 'Stock', cap: 'reports.stock', params: ['period', 'manufacturer', 'q'],
    note: 'Every stock movement in the period. Search by item name or barcode.',
    run: async (p) => ({
      columns: [c('at', 'When', 'datetime'), c('barcode', 'Barcode'), c('company', 'Company'), c('item', 'Item'), c('mrp', 'MRP', 'money'),
        c('reason', 'Movement'), c('bucket', 'Bucket'), c('qty_change', 'Qty', 'int'), c('ref', 'Reference'), c('note', 'Note'), c('user_name', 'By')],
      rows: await rows(pool, `
        SELECT l.created_at AS at, b.barcode, m.name AS company, i.name AS item, s.mrp, l.reason, l.bucket, l.qty_change,
               coalesce(rc.receipt_no, ld.load_no, cn.cn_no, l.ref_type || ' ' || l.ref_id) AS ref, l.note, u.full_name AS user_name
          FROM stock_ledger l JOIN batch b ON b.id = l.batch_id JOIN sku s ON s.id = b.sku_id ${SKU_JOINS}
          JOIN app_user u ON u.id = l.user_id
          LEFT JOIN receipt rc ON l.ref_type = 'receipt' AND rc.id = l.ref_id
          LEFT JOIN load ld ON l.ref_type = 'load' AND ld.id = l.ref_id
          LEFT JOIN credit_note cn ON l.ref_type = 'credit_note' AND cn.id = l.ref_id
         WHERE ${PERIOD(IST('l.created_at'), 1)} AND ($3::int IS NULL OR m.id = $3)
           AND ($4::text IS NULL OR i.name ILIKE '%' || $4 || '%' OR b.barcode = $4)
         ORDER BY l.id LIMIT 20000`, [p.from ?? null, p.to ?? null, p.manufacturer_id ?? null, p.q || null]),
    }),
  },
  'near-expiry': {
    title: 'Near-expiry batches', group: 'Stock', cap: 'reports.stock', params: ['days', 'manufacturer'],
    run: async (p) => {
      const days = p.days ?? Number((await one(pool, "SELECT value FROM setting WHERE key = 'near_expiry_days'"))?.value ?? 60);
      return {
        columns: [...ITEM_COLS, c('barcode', 'Barcode'), c('expiry', 'Expiry'), c('days_left', 'Days left', 'int'), c('sellable_qty', 'Qty', 'int')],
        rows: await rows(pool, `
          SELECT m.name AS company, i.item_group, i.name AS item, ${PACK} AS pack, s.mrp, b.barcode, to_char(b.expiry_month, 'MM/YYYY') AS expiry,
                 (b.expiry_month + interval '1 month')::date - ${IST('now()')} AS days_left, b.sellable_qty
            FROM batch b JOIN sku s ON s.id = b.sku_id ${SKU_JOINS}
           WHERE b.sellable_qty > 0 AND NOT batch_is_expired(b.expiry_month)
             AND (b.expiry_month + interval '1 month')::date - ${IST('now()')} <= $1 AND ($2::int IS NULL OR m.id = $2)
           ORDER BY b.expiry_month, m.name, i.name`, [days, p.manufacturer_id ?? null]),
      };
    },
  },
  expired: {
    title: 'Expired stock', group: 'Stock', cap: 'reports.stock', params: ['manufacturer'],
    run: async (p) => ({
      columns: [...ITEM_COLS, c('barcode', 'Barcode'), c('expiry', 'Expiry'), c('sellable_qty', 'Qty', 'int')],
      rows: await rows(pool, `
        SELECT m.name AS company, i.item_group, i.name AS item, ${PACK} AS pack, s.mrp, b.barcode, to_char(b.expiry_month, 'MM/YYYY') AS expiry, b.sellable_qty
          FROM batch b JOIN sku s ON s.id = b.sku_id ${SKU_JOINS}
         WHERE b.sellable_qty > 0 AND batch_is_expired(b.expiry_month) AND ($1::int IS NULL OR m.id = $1)
         ORDER BY b.expiry_month, m.name, i.name`, [p.manufacturer_id ?? null]),
    }),
  },
  'low-stock': {
    title: 'Low stock (below minimum)', group: 'Stock', cap: 'reports.stock', params: ['manufacturer'],
    run: async (p) => ({
      columns: [...ITEM_COLS, c('min_stock', 'Minimum', 'int'), c('available_qty', 'Available', 'int'), c('short', 'Short by', 'int')],
      rows: await rows(pool, `
        SELECT m.name AS company, i.item_group, i.name AS item, ${PACK} AS pack, s.mrp, i.min_stock,
               st.physical_qty - st.reserved_qty AS available_qty, i.min_stock - (st.physical_qty - st.reserved_qty) AS short
          FROM sku s JOIN sku_stock st ON st.sku_id = s.id ${SKU_JOINS}
         WHERE i.active AND i.min_stock IS NOT NULL AND st.physical_qty - st.reserved_qty < i.min_stock AND ($1::int IS NULL OR m.id = $1)
         ORDER BY m.name, i.name`, [p.manufacturer_id ?? null]),
    }),
  },
  'stock-value': {
    title: 'Stock value at cost', group: 'Stock', cap: 'cost.view', params: ['manufacturer'],
    note: 'Sellable, unexpired units × purchase cost per unit. Batches without a cost are counted separately.',
    run: async (p) => ({
      columns: [...ITEM_COLS, c('boxes', 'Qty', 'int'), c('value', 'Value at cost', 'money'), c('boxes_without_cost', 'Qty without cost', 'int')],
      rows: await rows(pool, `
        SELECT m.name AS company, i.item_group, i.name AS item, ${PACK} AS pack, s.mrp, sum(b.sellable_qty)::int AS boxes,
               coalesce(sum(b.sellable_qty * b.cost_per_box), 0) AS value,
               coalesce(sum(b.sellable_qty) FILTER (WHERE b.cost_per_box IS NULL), 0)::int AS boxes_without_cost
          FROM batch b JOIN sku s ON s.id = b.sku_id ${SKU_JOINS}
         WHERE b.sellable_qty > 0 AND NOT batch_is_expired(b.expiry_month) AND ($1::int IS NULL OR m.id = $1)
         GROUP BY m.name, i.item_group, i.name, i.unit, i.content, s.mrp
         ORDER BY m.name, i.name, s.mrp`, [p.manufacturer_id ?? null]),
    }),
  },

  // ---------- Orders ----------
  'pending-reservations': {
    title: 'Pending reservations by district → area → store', group: 'Orders', cap: 'orders.manage', params: ['district'],
    run: async (p) => ({
      columns: [c('district', 'District'), c('area', 'Area'), c('store', 'Store'), c('order_no', 'Order'), c('submitted_at', 'Submitted', 'datetime'),
        c('rep', 'Rep'), c('company', 'Company'), c('item', 'Item'), c('mrp', 'MRP', 'money'), c('open_qty', 'Open qty', 'int'),
        c('rate', 'Rate', 'money'), c('value', 'Value', 'money')],
      rows: await rows(pool, `
        SELECT d.name AS district, a.name AS area, st.name AS store, o.order_no, o.submitted_at, u.full_name AS rep,
               m.name AS company, i.name AS item, s.mrp, l.qty_ordered - l.qty_invoiced - l.qty_cancelled AS open_qty, l.rate_locked AS rate,
               (l.qty_ordered - l.qty_invoiced - l.qty_cancelled) * l.rate_locked AS value
          FROM order_line l JOIN sales_order o ON o.id = l.order_id JOIN store st ON st.id = o.store_id AND st.active
          JOIN area a ON a.id = st.area_id JOIN district d ON d.id = st.district_id JOIN app_user u ON u.id = o.rep_id
          JOIN sku s ON s.id = l.sku_id ${SKU_JOINS}
         WHERE o.status = 'SUBMITTED' AND l.qty_ordered - l.qty_invoiced - l.qty_cancelled > 0 AND ($1::int IS NULL OR d.id = $1)
         ORDER BY d.name, a.name, st.name, o.id, m.name, i.name`, [p.district_id ?? null]),
    }),
  },
  'stale-orders': {
    title: 'Stale orders', group: 'Orders', cap: 'orders.manage', params: ['district'],
    note: 'Submitted orders still open after the stale-order days set in Settings.',
    run: async (p) => ({
      columns: [c('order_no', 'Order'), c('submitted_at', 'Submitted', 'datetime'), c('days_old', 'Days old', 'int'), c('store', 'Store'),
        c('area', 'Area'), c('district', 'District'), c('rep', 'Rep'), c('open_boxes', 'Open qty', 'int'), c('value', 'Open value', 'money')],
      rows: await rows(pool, `
        SELECT o.order_no, o.submitted_at, ${IST('now()')} - ${IST('o.submitted_at')} AS days_old, st.name AS store, a.name AS area,
               d.name AS district, u.full_name AS rep, sum(l.qty_ordered - l.qty_invoiced - l.qty_cancelled)::int AS open_boxes,
               sum((l.qty_ordered - l.qty_invoiced - l.qty_cancelled) * l.rate_locked) AS value
          FROM sales_order o JOIN order_line l ON l.order_id = o.id JOIN store st ON st.id = o.store_id AND st.active
          JOIN area a ON a.id = st.area_id JOIN district d ON d.id = st.district_id JOIN app_user u ON u.id = o.rep_id
         WHERE o.status = 'SUBMITTED' AND ($1::int IS NULL OR d.id = $1)
           AND o.submitted_at < now() - make_interval(days => (SELECT value::int FROM setting WHERE key = 'stale_order_days'))
         GROUP BY o.id, st.name, a.name, d.name, u.full_name
        HAVING sum(l.qty_ordered - l.qty_invoiced - l.qty_cancelled) > 0
         ORDER BY o.submitted_at`, [p.district_id ?? null]),
    }),
  },
  'auto-reduced': {
    title: 'Auto-reduced order lines', group: 'Orders', cap: 'orders.manage', params: ['period'],
    note: 'Lines cut because stock went down (expiry, adjustments). Period is the order submission date.',
    run: async (p) => ({
      columns: [c('order_no', 'Order'), c('submitted_at', 'Submitted', 'datetime'), c('store', 'Store'), c('rep', 'Rep'), c('company', 'Company'),
        c('item', 'Item'), c('mrp', 'MRP', 'money'), c('qty_ordered', 'Ordered', 'int'), c('auto_reduced', 'Cut', 'int')],
      rows: await rows(pool, `
        SELECT o.order_no, o.submitted_at, st.name AS store, u.full_name AS rep, m.name AS company, i.name AS item, s.mrp,
               l.qty_ordered, l.auto_reduced
          FROM order_line l JOIN sales_order o ON o.id = l.order_id JOIN store st ON st.id = o.store_id AND st.active JOIN app_user u ON u.id = o.rep_id
          JOIN sku s ON s.id = l.sku_id ${SKU_JOINS}
         WHERE l.auto_reduced > 0 AND ${PERIOD(IST('o.submitted_at'), 1)}
         ORDER BY o.submitted_at DESC`, [p.from ?? null, p.to ?? null]),
    }),
  },

  // ---------- Dispatch ----------
  loads: {
    title: 'Loads by date / district / vehicle', group: 'Dispatch', cap: 'dispatch.plan', params: ['period', 'district', 'q'],
    note: 'Search by vehicle number.',
    run: async (p) => ({
      columns: [c('load_no', 'Load'), c('load_date', 'Date', 'date'), c('district', 'District'), c('vehicle_no', 'Vehicle'), c('driver_name', 'Driver'),
        c('status', 'Status'), c('orders', 'Orders', 'int'), c('boxes', 'Qty', 'int'), c('invoices', 'Invoices', 'int'), c('value', 'Invoiced', 'money')],
      rows: await rows(pool, `
        SELECT ld.load_no, ld.load_date, d.name AS district, ld.vehicle_no, ld.driver_name, ld.status,
               (SELECT count(DISTINCT l.order_id) FROM load_line ll JOIN order_line l ON l.id = ll.order_line_id WHERE ll.load_id = ld.id)::int AS orders,
               (SELECT coalesce(sum(planned_qty), 0) FROM load_line WHERE load_id = ld.id)::int AS boxes,
               (SELECT count(*) FROM invoice WHERE load_id = ld.id)::int AS invoices,
               (SELECT coalesce(sum(total), 0) FROM invoice WHERE load_id = ld.id) AS value
          FROM load ld JOIN district d ON d.id = ld.district_id
         WHERE ${PERIOD('ld.load_date', 1)} AND ($3::int IS NULL OR d.id = $3) AND ($4::text IS NULL OR ld.vehicle_no ILIKE '%' || $4 || '%')
         ORDER BY ld.load_date DESC, ld.id DESC`, [p.from ?? null, p.to ?? null, p.district_id ?? null, p.q || null]),
    }),
  },

  // ---------- Sales ----------
  sales: {
    title: 'Sales (net of returns)', group: 'Sales', cap: 'orders.manage', params: ['period', 'group_by', 'district', 'manufacturer'],
    note: 'Invoices dated in the period minus returns received in the period (R25), at invoice rates.',
    run: async (p) => {
      // Key columns per grouping; every expression reads the combined rows `x` below.
      const keys: Record<Params['group_by'], { cols: Col[]; expr: string[] }> = {
        store: { cols: [c('store', 'Store'), c('district', 'District')], expr: ['x.store_name', 'x.district'] },
        item: { cols: [c('company', 'Company'), c('item', 'Item'), c('mrp', 'MRP', 'money')], expr: ['x.manufacturer', 'x.item_name', 'x.mrp'] },
        manufacturer: { cols: [c('company', 'Company')], expr: ['x.manufacturer'] },
        district: { cols: [c('district', 'District')], expr: ['x.district'] },
        date: { cols: [c('day', 'Date', 'date')], expr: ['x.d'] },
        month: { cols: [c('month', 'Month')], expr: [`to_char(x.d, 'YYYY-MM')`] },
      };
      const k = keys[p.group_by];
      const sel = k.expr.map((e, n) => `${e} AS ${k.cols[n].key}`).join(', ');
      const positions = k.cols.map((_, n) => n + 1).join(', ');
      return {
        columns: [...k.cols, c('boxes', 'Qty sold', 'int'), c('sales', 'Sales', 'money'), c('returned_boxes', 'Qty returned', 'int'),
          c('returns', 'Returns', 'money'), c('net', 'Net sales', 'money')],
        rows: await rows(pool, `
          WITH x AS (
            SELECT v.invoice_date AS d, v.store_name, v.district, v.store_id, il.manufacturer, il.item_name, il.mrp, il.sku_id,
                   il.qty AS boxes, il.amount AS sales, 0 AS returned_boxes, 0::numeric AS returns
              FROM invoice_line il JOIN invoice v ON v.id = il.invoice_id
             WHERE ${PERIOD('v.invoice_date', 1)}
            UNION ALL
            SELECT cn.cn_date, v.store_name, v.district, v.store_id, il.manufacturer, il.item_name, il.mrp, il.sku_id,
                   0, 0, rl.received_qty, rl.received_qty * rl.rate
              FROM return_line rl JOIN credit_note cn ON cn.id = rl.credit_note_id JOIN invoice_line il ON il.id = rl.invoice_line_id
              JOIN invoice v ON v.id = cn.invoice_id
             WHERE cn.status = 'RECEIVED' AND rl.received_qty > 0 AND ${PERIOD('cn.cn_date', 1)}
          )
          SELECT ${sel}, sum(x.boxes)::int AS boxes, sum(x.sales) AS sales, sum(x.returned_boxes)::int AS returned_boxes,
                 sum(x.returns) AS returns, sum(x.sales) - sum(x.returns) AS net
            FROM x JOIN sku s ON s.id = x.sku_id JOIN item i ON i.id = s.item_id JOIN store st ON st.id = x.store_id AND st.active
           WHERE ($3::int IS NULL OR st.district_id = $3) AND ($4::int IS NULL OR i.manufacturer_id = $4)
           GROUP BY ${positions} ORDER BY ${p.group_by === 'date' || p.group_by === 'month' ? positions : 'net DESC'}`,
          [p.from ?? null, p.to ?? null, p.district_id ?? null, p.manufacturer_id ?? null]),
      };
    },
  },
  'invoice-register': {
    title: 'Invoice register', group: 'Sales', cap: 'orders.manage', params: ['period', 'district'],
    run: async (p) => ({
      columns: [c('invoice_no', 'Invoice'), c('invoice_date', 'Date', 'date'), c('store_name', 'Store'), c('store_area', 'Area'), c('district', 'District'),
        c('load_no', 'Load'), c('vehicle_no', 'Vehicle'), c('boxes', 'Qty', 'int'), c('total', 'Amount', 'money'),
        c('returned', 'Returned (all time)', 'money'), c('net', 'Net', 'money')],
      rows: await rows(pool, `
        SELECT v.invoice_no, v.invoice_date, v.store_name, v.store_area, v.district, ld.load_no, v.vehicle_no,
               (SELECT sum(qty) FROM invoice_line WHERE invoice_id = v.id)::int AS boxes, v.total,
               coalesce((SELECT sum(total) FROM credit_note WHERE invoice_id = v.id AND status = 'RECEIVED'), 0) AS returned,
               v.total - coalesce((SELECT sum(total) FROM credit_note WHERE invoice_id = v.id AND status = 'RECEIVED'), 0) AS net
          FROM invoice v JOIN load ld ON ld.id = v.load_id JOIN store st ON st.id = v.store_id AND st.active
         WHERE ${PERIOD('v.invoice_date', 1)} AND ($3::int IS NULL OR st.district_id = $3)
         ORDER BY v.id`, [p.from ?? null, p.to ?? null, p.district_id ?? null]),
    }),
  },
  'credit-note-register': {
    title: 'Credit note register', group: 'Sales', cap: 'orders.manage', params: ['period', 'district'],
    run: async (p) => ({
      columns: [c('cn_no', 'Credit note'), c('cn_date', 'Date', 'date'), c('invoice_no', 'Invoice'), c('invoice_date', 'Invoice date', 'date'),
        c('store_name', 'Store'), c('district', 'District'), c('boxes', 'Qty', 'int'), c('damaged', 'Damaged (written off)', 'int'), c('total', 'Credit', 'money'), c('received_by', 'Received by')],
      rows: await rows(pool, `
        SELECT cn.cn_no, cn.cn_date, v.invoice_no, v.invoice_date, v.store_name, v.district,
               (SELECT sum(received_qty) FROM return_line WHERE credit_note_id = cn.id)::int AS boxes,
               (SELECT coalesce(sum(rr.qty), 0) FROM return_receipt rr JOIN return_line rl ON rl.id = rr.return_line_id
                 WHERE rl.credit_note_id = cn.id AND rr.condition = 'DAMAGED')::int AS damaged, cn.total, u.full_name AS received_by
          FROM credit_note cn JOIN invoice v ON v.id = cn.invoice_id JOIN store st ON st.id = cn.store_id AND st.active
          JOIN app_user u ON u.id = cn.received_by
         WHERE cn.status = 'RECEIVED' AND ${PERIOD('cn.cn_date', 1)} AND ($3::int IS NULL OR st.district_id = $3)
         ORDER BY cn.id`, [p.from ?? null, p.to ?? null, p.district_id ?? null]),
    }),
  },
  margin: {
    title: 'Margin by item', group: 'Sales', cap: 'cost.view', params: ['period', 'manufacturer'],
    note: 'Invoiced units in the period, valued at invoice rate and at the cost of the batch each unit came from. Units from batches without a cost are left out of the margin.',
    run: async (p) => ({
      columns: [...ITEM_COLS.filter((x) => x.key !== 'item_group'), c('boxes', 'Qty sold', 'int'), c('sales', 'Sales', 'money'),
        c('cost', 'Cost', 'money'), c('margin', 'Margin', 'money'), c('margin_pct', 'Margin %', 'pct'), c('boxes_without_cost', 'Qty without cost', 'int')],
      rows: await rows(pool, `
        SELECT il.manufacturer AS company, il.item_name AS item, il.packaging, il.pack, il.mrp, sum(x.qty)::int AS boxes, sum(x.qty * il.rate) AS sales,
               sum(x.qty * b.cost_per_box) AS cost,
               sum(x.qty * il.rate) FILTER (WHERE b.cost_per_box IS NOT NULL) - coalesce(sum(x.qty * b.cost_per_box), 0) AS margin,
               round(100 * (sum(x.qty * il.rate) FILTER (WHERE b.cost_per_box IS NOT NULL) - coalesce(sum(x.qty * b.cost_per_box), 0))
                     / nullif(sum(x.qty * il.rate) FILTER (WHERE b.cost_per_box IS NOT NULL), 0), 1) AS margin_pct,
               coalesce(sum(x.qty) FILTER (WHERE b.cost_per_box IS NULL), 0)::int AS boxes_without_cost
          FROM invoice_line_batch x JOIN invoice_line il ON il.id = x.invoice_line_id JOIN invoice v ON v.id = il.invoice_id
          JOIN store st ON st.id = v.store_id AND st.active JOIN batch b ON b.id = x.batch_id JOIN sku s ON s.id = il.sku_id ${SKU_JOINS}
         WHERE ${PERIOD('v.invoice_date', 1)} AND ($3::int IS NULL OR m.id = $3)
         GROUP BY il.manufacturer, il.item_name, il.packaging, il.pack, il.mrp
         ORDER BY margin DESC NULLS LAST`, [p.from ?? null, p.to ?? null, p.manufacturer_id ?? null]),
    }),
  },

  // ---------- Reps ----------
  'rep-orders-by-month': {
    title: 'Rep orders by month', group: 'Reps', cap: 'orders.create', params: ['period', 'rep'],
    note: 'Submitted orders by submission month; cancelled and auto-reduced units are not counted.',
    run: async (p, req) => ({
      columns: [c('rep', 'Rep'), c('month', 'Month'), c('orders', 'Orders', 'int'), c('stores', 'Stores', 'int'), c('boxes', 'Qty', 'int'), c('value', 'Value', 'money')],
      rows: await rows(pool, `
        SELECT u.full_name AS rep, to_char(${IST('o.submitted_at')}, 'YYYY-MM') AS month, count(DISTINCT o.id)::int AS orders,
               count(DISTINCT o.store_id)::int AS stores, sum(l.qty_ordered - l.qty_cancelled)::int AS boxes,
               sum((l.qty_ordered - l.qty_cancelled) * l.rate_locked) AS value
          FROM sales_order o JOIN store st ON st.id = o.store_id AND st.active JOIN order_line l ON l.order_id = o.id JOIN app_user u ON u.id = o.rep_id
         WHERE o.submitted_at IS NOT NULL AND o.status <> 'CANCELLED' AND ${PERIOD(IST('o.submitted_at'), 1)} AND ($3::int IS NULL OR o.rep_id = $3)
         GROUP BY u.full_name, month ORDER BY u.full_name, month`, [p.from ?? null, p.to ?? null, repFilter(p, req)]),
    }),
  },
  'rep-commission': {
    title: 'Sales rep volume (for commission)', group: 'Reps', cap: 'reports.commission', params: ['period', 'rep'],
    note: 'Per rep and item in the period: units ordered (by order date), invoiced (by invoice date) and returned (by credit-note date). Net = invoiced − returned. Commission itself is worked out outside the system.',
    run: async (p, req) => ({
      columns: [c('rep', 'Rep'), c('company', 'Company'), c('item_group', 'Group'), c('item', 'Item'), c('mrp', 'MRP', 'money'),
        c('ordered', 'Ordered qty', 'int'), c('invoiced', 'Invoiced qty', 'int'), c('invoiced_value', 'Invoiced value', 'money'),
        c('returned', 'Returned qty', 'int'), c('returned_value', 'Returned value', 'money'),
        c('net_boxes', 'Net qty', 'int'), c('net_value', 'Net value', 'money')],
      rows: await rows(pool, `
        WITH x AS (
          SELECT o.rep_id, l.sku_id, (l.qty_ordered - l.qty_cancelled) AS ordered, 0 AS invoiced, 0::numeric AS invoiced_value, 0 AS returned, 0::numeric AS returned_value
            FROM sales_order o JOIN store st ON st.id = o.store_id AND st.active JOIN order_line l ON l.order_id = o.id
           WHERE o.submitted_at IS NOT NULL AND o.status <> 'CANCELLED' AND ${PERIOD(IST('o.submitted_at'), 1)}
          UNION ALL
          SELECT o.rep_id, il.sku_id, 0, il.qty, il.amount, 0, 0
            FROM invoice_line il JOIN invoice v ON v.id = il.invoice_id JOIN store st ON st.id = v.store_id AND st.active
            JOIN order_line l ON l.id = il.order_line_id JOIN sales_order o ON o.id = l.order_id
           WHERE ${PERIOD('v.invoice_date', 1)}
          UNION ALL
          SELECT o.rep_id, il.sku_id, 0, 0, 0, rl.received_qty, rl.received_qty * rl.rate
            FROM return_line rl JOIN credit_note cn ON cn.id = rl.credit_note_id JOIN store st ON st.id = cn.store_id AND st.active
            JOIN invoice_line il ON il.id = rl.invoice_line_id JOIN order_line l ON l.id = il.order_line_id JOIN sales_order o ON o.id = l.order_id
           WHERE cn.status = 'RECEIVED' AND rl.received_qty > 0 AND ${PERIOD('cn.cn_date', 1)}
        )
        SELECT u.full_name AS rep, m.name AS company, i.item_group, i.name AS item, s.mrp,
               sum(x.ordered)::int AS ordered, sum(x.invoiced)::int AS invoiced, sum(x.invoiced_value) AS invoiced_value,
               sum(x.returned)::int AS returned, sum(x.returned_value) AS returned_value,
               (sum(x.invoiced) - sum(x.returned))::int AS net_boxes, sum(x.invoiced_value) - sum(x.returned_value) AS net_value
          FROM x JOIN app_user u ON u.id = x.rep_id JOIN sku s ON s.id = x.sku_id ${SKU_JOINS}
         WHERE ($3::int IS NULL OR x.rep_id = $3)
         GROUP BY u.full_name, m.name, i.item_group, i.name, s.mrp
         ORDER BY u.full_name, m.name, i.name, s.mrp`, [p.from ?? null, p.to ?? null, repFilter(p, req)]),
    }),
  },
  'rep-items-near-far': {
    title: 'Rep-wise item orders, Near / Far', group: 'Reps', cap: 'orders.create', params: ['period', 'rep', 'manufacturer'],
    note: 'As in the old RepBulkOrders report: ordered units and value split by store distance.',
    run: async (p, req) => ({
      columns: [c('rep', 'Rep'), c('company', 'Company'), c('item_group', 'Group'), c('item', 'Item'), c('mrp', 'MRP', 'money'),
        c('near_qty', 'Near qty', 'int'), c('near_value', 'Near value', 'money'), c('far_qty', 'Far qty', 'int'),
        c('far_value', 'Far value', 'money'), c('value', 'Total value', 'money')],
      rows: await rows(pool, `
        SELECT u.full_name AS rep, m.name AS company, i.item_group, i.name AS item, s.mrp,
               coalesce(sum(l.qty_ordered - l.qty_cancelled) FILTER (WHERE st.distance = 'NEAR'), 0)::int AS near_qty,
               coalesce(sum((l.qty_ordered - l.qty_cancelled) * l.rate_locked) FILTER (WHERE st.distance = 'NEAR'), 0) AS near_value,
               coalesce(sum(l.qty_ordered - l.qty_cancelled) FILTER (WHERE st.distance = 'FAR'), 0)::int AS far_qty,
               coalesce(sum((l.qty_ordered - l.qty_cancelled) * l.rate_locked) FILTER (WHERE st.distance = 'FAR'), 0) AS far_value,
               sum((l.qty_ordered - l.qty_cancelled) * l.rate_locked) AS value
          FROM sales_order o JOIN order_line l ON l.order_id = o.id JOIN store st ON st.id = o.store_id AND st.active JOIN app_user u ON u.id = o.rep_id
          JOIN sku s ON s.id = l.sku_id ${SKU_JOINS}
         WHERE o.submitted_at IS NOT NULL AND o.status <> 'CANCELLED' AND l.qty_ordered > l.qty_cancelled
           AND ${PERIOD(IST('o.submitted_at'), 1)} AND ($3::int IS NULL OR o.rep_id = $3) AND ($4::int IS NULL OR m.id = $4)
         GROUP BY u.full_name, m.name, i.item_group, i.name, s.mrp
         ORDER BY u.full_name, m.name, i.item_group, i.name, s.mrp`,
        [p.from ?? null, p.to ?? null, repFilter(p, req), p.manufacturer_id ?? null]),
    }),
  },
};

export async function reportRoutes(app: FastifyInstance) {
  // The reports this user may run, grouped for the menu.
  // Reports are for Admins and Super Admins only (R38).
  app.get('/reports', async (req) => { requireCap(req, 'reports.view'); return Object.entries(REPORTS)
    .filter(([, r]) => can(req, r.cap))
    .map(([id, r]) => ({ id, title: r.title, group: r.group, params: r.params, note: r.note ?? null,
      // Admins may pick any rep; reps always see their own figures.
      rep_choice: r.params.includes('rep') && can(req, 'orders.manage') })); });

  // Sales reps, for the admins' rep filter.
  app.get('/reports/reps', async (req) => {
    if (!can(req, 'orders.manage')) throw new HttpError(403, 'You do not have permission to see this');
    return rows(pool, `SELECT id, full_name FROM app_user WHERE role = 'SALES_REP' OR id IN (SELECT DISTINCT rep_id FROM sales_order)
                        ORDER BY active DESC, full_name`);
  });

  app.get('/reports/:id', async (req) => {
    requireCap(req, 'reports.view');
    const r = REPORTS[(req.params as any).id];
    if (!r) throw notFound('Report');
    if (!can(req, r.cap)) throw new HttpError(403, 'You do not have permission to see this report');
    return r.run(paramsSchema.parse(req.query), req);
  });
}
