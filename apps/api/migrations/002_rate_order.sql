-- Rule 20a: rates must satisfy R1 >= R2 >= R3.
-- Rates imported from the old system that break the rule are sorted high-to-low
-- (agreed with the product owner), and every change is recorded in the audit log.

WITH bad AS (
  SELECT id, r1, r2, r3,
         greatest(r1, r2, r3) AS n1,
         r1 + r2 + r3 - greatest(r1, r2, r3) - least(r1, r2, r3) AS n2,
         least(r1, r2, r3) AS n3
    FROM sku
   WHERE r1 IS NOT NULL AND NOT (r1 >= r2 AND r2 >= r3)
), logged AS (
  INSERT INTO audit_log (user_id, action, entity, entity_id, details)
  SELECT NULL, 'AUTO_SORT_RATES', 'sku', id::text,
         jsonb_build_object('before', jsonb_build_object('r1', r1, 'r2', r2, 'r3', r3),
                            'after', jsonb_build_object('r1', n1, 'r2', n2, 'r3', n3))
    FROM bad
)
UPDATE sku s SET r1 = bad.n1, r2 = bad.n2, r3 = bad.n3
  FROM bad WHERE s.id = bad.id;

ALTER TABLE sku ADD CONSTRAINT sku_rate_order CHECK (r1 >= r2 AND r2 >= r3);
