-- Rule 11b (revised): goods are put into stock — batch numbers, box codes and labels — as the truck is unloaded.
-- The Super Admin's approval only confirms or changes R1/R2/R3 and releases the boxes for reservation.
-- A box not yet approved is in the warehouse but not available: it can't be ordered or loaded.

ALTER TABLE box ADD COLUMN approved boolean NOT NULL DEFAULT true;

-- physical_qty is what can be reserved and loaded: sellable, not expired, approved. pending_qty: waiting for approval.
CREATE OR REPLACE VIEW sku_stock AS
SELECT s.id AS sku_id,
       (coalesce(sum(b.sellable_qty) FILTER (WHERE NOT batch_is_expired(b.expiry_month)), 0) - p.pending)::int AS physical_qty,
       coalesce(sum(b.sellable_qty) FILTER (WHERE batch_is_expired(b.expiry_month)), 0)::int AS expired_qty,
       (SELECT coalesce(sum(i.qty), 0)::int FROM inspection_item i WHERE i.sku_id = s.id AND i.status = 'PENDING') AS inspection_qty,
       r.reserved_qty,
       p.pending AS pending_qty
  FROM sku s
  JOIN sku_reserved r ON r.sku_id = s.id
  LEFT JOIN batch b ON b.sku_id = s.id
  LEFT JOIN LATERAL (SELECT count(*)::int AS pending FROM box x JOIN batch bb ON bb.id = x.batch_id
                      WHERE bb.sku_id = s.id AND NOT x.approved AND x.status = 'IN_STOCK'
                        AND NOT batch_is_expired(bb.expiry_month)) p ON true
 GROUP BY s.id, r.reserved_qty, p.pending;
