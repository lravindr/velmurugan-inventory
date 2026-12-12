-- Rule 29a: every box has its own label code — the batch barcode plus the box number, e.g. 1000123-07 — so a box
-- can be scanned only once (no double counting when loading) and every box still shows which batch it is from.
-- Batch stock figures stay as they are; each box also carries where it is now.

CREATE FUNCTION box_code(barcode text, seq int) RETURNS text IMMUTABLE LANGUAGE sql AS
  $$ SELECT barcode || '-' || lpad(seq::text, greatest(2, length(seq::text)), '0') $$;

CREATE TABLE box (
  id        serial PRIMARY KEY,
  batch_id  int  NOT NULL REFERENCES batch(id),
  seq       int  NOT NULL CHECK (seq > 0),             -- box number within the batch; continues across a truck's parts
  code      text NOT NULL UNIQUE,                       -- box_code(batch.barcode, seq): what the label's barcode holds
  status    text NOT NULL DEFAULT 'IN_STOCK'
            CHECK (status IN ('IN_STOCK', 'ON_TRUCK', 'OUT', 'WRITTEN_OFF')),
  UNIQUE (batch_id, seq)
);
CREATE INDEX box_batch_status ON box (batch_id, status);

-- Which box each loading scan and each returned box was.
ALTER TABLE load_scan ADD COLUMN box_id int REFERENCES box(id);
ALTER TABLE return_receipt ADD COLUMN box_id int REFERENCES box(id);

-- Boxes for stock already received: the sellable ones are in stock (or on an open truck), the rest have left.
INSERT INTO box (batch_id, seq, code, status)
SELECT b.id, n, box_code(b.barcode, n),
       CASE WHEN n <= b.sellable_qty - coalesce(t.on_truck, 0) THEN 'IN_STOCK'
            WHEN n <= b.sellable_qty THEN 'ON_TRUCK'
            ELSE 'OUT' END
  FROM batch b
  LEFT JOIN LATERAL (SELECT sum(sc.qty)::int AS on_truck FROM load_scan sc JOIN load_line ll ON ll.id = sc.load_line_id
                      WHERE sc.batch_id = b.id AND ll.load_open) t ON true
  CROSS JOIN LATERAL generate_series(1, b.received_qty) n;
