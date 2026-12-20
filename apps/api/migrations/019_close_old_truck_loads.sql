-- Rule 3 (Dec 2026): no trucks. Truck loads still open from before (several orders, no single order) can't follow
-- the new flow. If nothing was scanned on them they are cancelled: their orders stay reserved and open, and the rep
-- generates a Delivery Note per order. (One with scans would need a person to decide; none is touched.)
UPDATE load_line SET load_open = false
 WHERE load_id IN (SELECT ld.id FROM load ld WHERE ld.order_id IS NULL AND ld.status = 'OPEN'
                      AND NOT EXISTS (SELECT 1 FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id WHERE ll.load_id = ld.id));
UPDATE load SET status = 'CANCELLED', closed_at = now()
 WHERE order_id IS NULL AND status = 'OPEN'
   AND NOT EXISTS (SELECT 1 FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id WHERE ll.load_id = load.id);
