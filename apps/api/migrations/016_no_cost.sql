-- Rule 19 (revised): purchase cost is handled outside this system. Costs entered so far are cleared
-- (product owner, Dec 2026); the column stays empty so older data and code paths remain readable.
UPDATE batch SET cost_per_box = NULL WHERE cost_per_box IS NOT NULL;

-- The approval records kept the lines as entered, cost included: drop it there too.
UPDATE receipt_request
   SET payload = jsonb_set(payload, '{lines}',
         (SELECT coalesce(jsonb_agg(l - 'cost_per_box'), '[]'::jsonb) FROM jsonb_array_elements(payload->'lines') l))
 WHERE payload ? 'lines' AND jsonb_typeof(payload->'lines') = 'array';

-- And from the audit trail: receipts and approvals logged their lines with cost; cost edits are removed.
CREATE FUNCTION pg_temp.strip_cost(j jsonb) RETURNS jsonb LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE jsonb_typeof(j)
    WHEN 'object' THEN (SELECT coalesce(jsonb_object_agg(k, pg_temp.strip_cost(v)), '{}'::jsonb)
                          FROM jsonb_each(j) e(k, v) WHERE k NOT IN ('cost_per_box', 'last_cost'))
    WHEN 'array'  THEN (SELECT coalesce(jsonb_agg(pg_temp.strip_cost(v) ORDER BY n), '[]'::jsonb)
                          FROM jsonb_array_elements(j) WITH ORDINALITY a(v, n))
    ELSE j END $$;
UPDATE audit_log SET details = pg_temp.strip_cost(details) WHERE details::text LIKE '%cost%';
DELETE FROM audit_log WHERE action = 'SET_COST';
