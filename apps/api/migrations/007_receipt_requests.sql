-- Rule 11b: new items are added while receiving, not from the Items page. A receipt that adds a new item
-- waits here for a Super Admin; nothing is created (no item, receipt number, barcode or stock) until approval.
-- The same goes for a new manufacturer, which is also added on Receive. A Super Admin's own receipts post at once.

CREATE TABLE receipt_request (
  id              serial PRIMARY KEY,
  manufacturer_id int  REFERENCES manufacturer(id),   -- null while the receipt adds a new manufacturer
  -- the receipt as entered: header fields plus lines, where a line has either item_id or new_item
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
  requested_by    int  NOT NULL REFERENCES app_user(id),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_by      int  REFERENCES app_user(id),
  decided_at      timestamptz,
  reject_reason   text NOT NULL DEFAULT '',
  receipt_id      int  REFERENCES receipt(id)   -- the receipt posted on approval
);

CREATE INDEX receipt_request_status ON receipt_request (status, requested_at);
