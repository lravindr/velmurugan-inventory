-- Returns and credit notes (R16, R24–R26, R37).
-- A Sales Admin records a return against an invoice (RECORDED, no stock change). Warehouse
-- receives the boxes, marking each Good or Damaged/Expired; only then does stock move and the
-- credit note get its number in the current FY, so the series stays gap-free.

CREATE TABLE credit_note (
  id           serial PRIMARY KEY,
  cn_no        text UNIQUE,                    -- VA/CN/2026-27/00001, set on receipt
  fy           text,
  cn_date      date,
  invoice_id   int  NOT NULL REFERENCES invoice(id),
  store_id     int  NOT NULL REFERENCES store(id),
  status       text NOT NULL DEFAULT 'RECORDED' CHECK (status IN ('RECORDED', 'RECEIVED', 'CANCELLED')),
  note         text NOT NULL DEFAULT '',
  total        numeric(12, 2) NOT NULL DEFAULT 0,  -- received boxes × invoice rate
  recorded_by  int  NOT NULL REFERENCES app_user(id),
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  received_by  int  REFERENCES app_user(id),
  received_at  timestamptz,
  cancelled_by int  REFERENCES app_user(id),
  cancelled_at timestamptz,
  CHECK ((status = 'RECEIVED') = (cn_no IS NOT NULL))
);
CREATE INDEX credit_note_invoice ON credit_note (invoice_id);
CREATE INDEX credit_note_status ON credit_note (status, recorded_at);

CREATE TABLE return_line (
  id              serial PRIMARY KEY,
  credit_note_id  int  NOT NULL REFERENCES credit_note(id),
  invoice_line_id int  NOT NULL REFERENCES invoice_line(id),
  sku_id          int  NOT NULL REFERENCES sku(id),
  qty             int  NOT NULL CHECK (qty > 0),       -- boxes recorded as coming back
  received_qty    int  NOT NULL DEFAULT 0 CHECK (received_qty >= 0 AND received_qty <= qty),
  rate            numeric(10, 2) NOT NULL,             -- the invoice's locked rate (R24)
  UNIQUE (credit_note_id, invoice_line_id)
);

-- What actually arrived, box group by box group.
CREATE TABLE return_receipt (
  id             serial PRIMARY KEY,
  return_line_id int  NOT NULL REFERENCES return_line(id),
  batch_id       int  REFERENCES batch(id),            -- null when the barcode was unknown (R37)
  condition      text NOT NULL CHECK (condition IN ('GOOD', 'INSPECTION')),
  qty            int  NOT NULL CHECK (qty > 0),
  CHECK (batch_id IS NOT NULL OR condition = 'INSPECTION')
);
