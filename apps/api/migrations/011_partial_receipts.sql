-- Rule 11e: a truck is received in parts. The Receiving Agent enters the truck once (header) and sends lines for
-- approval as they are unloaded; each part is approved on its own. The truck gets one receipt number, on its first
-- approved part; later parts add to that receipt, and boxes of the same item + MRP + expiry + cost join the batch
-- (same barcode). "Truck done" closes it.
CREATE TABLE truck (
  id                    serial PRIMARY KEY,
  receipt_date          date NOT NULL,
  manufacturer_id       int  REFERENCES manufacturer(id),
  new_manufacturer      text,                       -- typed by the Receiving Agent; created on the first approval
  vehicle_no            text NOT NULL,
  supplier_invoice_no   text,
  supplier_invoice_date date,
  status                text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE')),
  receipt_id            int  REFERENCES receipt(id), -- set when the first part is approved
  created_item_ids      int[] NOT NULL DEFAULT '{}', -- new items created by its parts, so a later part can reuse them
  created_by            int  NOT NULL REFERENCES app_user(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  done_at               timestamptz,
  CHECK ((manufacturer_id IS NULL) <> (new_manufacturer IS NULL))
);
CREATE INDEX truck_open ON truck (created_by) WHERE status = 'OPEN';

ALTER TABLE receipt_request
  ADD COLUMN truck_id int REFERENCES truck(id),
  ADD COLUMN posted   jsonb;   -- [{batch_id, qty}] put into stock on approval: labels print just these boxes
