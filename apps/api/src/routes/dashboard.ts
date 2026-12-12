import type { FastifyInstance } from 'fastify';
import { one, pool, rows } from '../db.js';
import { can, requireCap } from '../auth.js';

export async function dashboardRoutes(app: FastifyInstance) {
  // Alerts (R32): near-expiry, low stock, expired, MRPs without rates.
  app.get('/alerts', async (req) => {
    requireCap(req, 'dashboard.view');
    const days = Number((await one(pool, "SELECT value FROM setting WHERE key = 'near_expiry_days'"))?.value ?? 60);
    const nearExpiry = await rows(pool, `
      SELECT b.id, b.barcode, to_char(b.expiry_month, 'MM/YYYY') AS expiry, b.sellable_qty, s.id AS sku_id, s.mrp,
             i.name AS item, m.name AS manufacturer,
             ((b.expiry_month + interval '1 month')::date - (now() AT TIME ZONE 'Asia/Kolkata')::date) AS days_left
        FROM batch b JOIN sku s ON s.id = b.sku_id JOIN item i ON i.id = s.item_id
        JOIN manufacturer m ON m.id = i.manufacturer_id
       WHERE b.sellable_qty > 0 AND NOT batch_is_expired(b.expiry_month)
         AND (b.expiry_month + interval '1 month')::date - (now() AT TIME ZONE 'Asia/Kolkata')::date <= $1
       ORDER BY b.expiry_month, m.name, i.name`, [days]);
    const lowStock = await rows(pool, `
      SELECT s.id AS sku_id, s.mrp, i.name AS item, m.name AS manufacturer, i.min_stock,
             st.physical_qty - st.reserved_qty AS available_qty
        FROM sku s JOIN sku_stock st ON st.sku_id = s.id JOIN item i ON i.id = s.item_id
        JOIN manufacturer m ON m.id = i.manufacturer_id
       WHERE i.active AND i.min_stock IS NOT NULL AND st.physical_qty - st.reserved_qty < i.min_stock
       ORDER BY m.name, i.name`);
    const counts = await one(pool, `
      SELECT (SELECT count(*) FROM batch WHERE batch_is_expired(expiry_month) AND sellable_qty > 0)::int AS expired_batches,
             (SELECT count(*) FROM sku s JOIN sku_stock st ON st.sku_id = s.id
               WHERE s.r1 IS NULL AND st.physical_qty > 0)::int AS unrated_in_stock,
             (SELECT count(*) FROM rate_request WHERE status = 'PENDING')::int AS rate_requests_pending,
             (SELECT count(*) FROM receipt_request WHERE status = 'PENDING')::int AS receipt_requests_pending,
             (SELECT count(*) FROM credit_note WHERE status = 'RECORDED')::int AS returns_to_receive,
             (SELECT coalesce(sum(physical_qty), 0) FROM sku_stock)::int AS total_boxes,
             (SELECT count(*) FROM sku_stock WHERE physical_qty > 0)::int AS skus_in_stock`);
    const value = can(req, 'cost.view')
      ? await one(pool, `SELECT coalesce(sum(b.sellable_qty * b.cost_per_box), 0) AS stock_value,
                                count(*) FILTER (WHERE b.cost_per_box IS NULL AND b.sellable_qty > 0)::int AS batches_without_cost
                           FROM batch b WHERE NOT batch_is_expired(b.expiry_month)`)
      : null;
    return { near_expiry_days: days, near_expiry: nearExpiry, low_stock: lowStock, ...counts, ...(value ?? {}) };
  });

  app.get('/audit', async (req) => {
    if (!can(req, 'users.manage')) return [];
    return rows(pool, `SELECT a.id, a.at, a.action, a.entity, a.entity_id, a.details, u.full_name AS user_name
                         FROM audit_log a LEFT JOIN app_user u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 300`);
  });
}
