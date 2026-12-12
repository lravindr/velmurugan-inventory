-- Milestone 2: orders with reservation, truck loads, scanning, invoices.
-- Rule numbers (R#) refer to docs/business-rules.md.

-- ---------- Orders ----------
CREATE TABLE sales_order (
  id           serial PRIMARY KEY,
  order_no     text UNIQUE,                    -- assigned on submit, so drafts don't leave gaps
  store_id     int  NOT NULL REFERENCES store(id),
  rep_id       int  NOT NULL REFERENCES app_user(id),   -- who took the order
  status       text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'SUBMITTED', 'CLOSED', 'CANCELLED')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  closed_at    timestamptz,
  CHECK ((status = 'DRAFT') = (submitted_at IS NULL) OR status = 'CANCELLED')
);
CREATE INDEX sales_order_store ON sales_order (store_id);
CREATE INDEX sales_order_rep ON sales_order (rep_id, status);

CREATE TABLE order_line (
  id            serial PRIMARY KEY,
  order_id      int  NOT NULL REFERENCES sales_order(id) ON DELETE CASCADE,
  sku_id        int  NOT NULL REFERENCES sku(id),
  qty_ordered   int  NOT NULL CHECK (qty_ordered > 0),
  rate_tier     smallint CHECK (rate_tier IN (1, 2, 3)),
  rate_locked   numeric(10, 2),                -- price fixed at submission (R21)
  qty_invoiced  int  NOT NULL DEFAULT 0 CHECK (qty_invoiced >= 0),
  qty_cancelled int  NOT NULL DEFAULT 0 CHECK (qty_cancelled >= 0),
  auto_reduced  int  NOT NULL DEFAULT 0 CHECK (auto_reduced >= 0),   -- part of qty_cancelled cut by R14/R31
  UNIQUE (order_id, sku_id),
  CHECK (qty_invoiced + qty_cancelled <= qty_ordered),
  CHECK (auto_reduced <= qty_cancelled)
);
CREATE INDEX order_line_sku ON order_line (sku_id);

-- Reserved = ordered − invoiced − cancelled on submitted orders (replaces the Milestone 1 placeholder).
CREATE OR REPLACE VIEW sku_reserved AS
  SELECT s.id AS sku_id,
         coalesce(sum(l.qty_ordered - l.qty_invoiced - l.qty_cancelled)
                  FILTER (WHERE o.status = 'SUBMITTED'), 0)::int AS reserved_qty
    FROM sku s
    LEFT JOIN order_line l ON l.sku_id = s.id
    LEFT JOIN sales_order o ON o.id = l.order_id
   GROUP BY s.id;

-- ---------- Truck loads (R4a, R5, R15, R36) ----------
CREATE TABLE load (
  id          serial PRIMARY KEY,
  load_no     text NOT NULL UNIQUE,
  load_date   date NOT NULL,
  district_id int  NOT NULL REFERENCES district(id),
  vehicle_no  text NOT NULL,
  driver_name text NOT NULL,
  status      text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'CANCELLED')),
  created_by  int  NOT NULL REFERENCES app_user(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  closed_by   int  REFERENCES app_user(id),
  closed_at   timestamptz
);

CREATE TABLE load_line (
  id            serial PRIMARY KEY,
  load_id       int  NOT NULL REFERENCES load(id),
  order_line_id int  NOT NULL REFERENCES order_line(id),
  planned_qty   int  NOT NULL CHECK (planned_qty > 0),
  load_open     boolean NOT NULL DEFAULT true,  -- mirrors load.status = 'OPEN'
  UNIQUE (load_id, order_line_id)
);
-- A line may be split across several open loads (a district can get more than one truck a day),
-- but the code never plans more than the line's open quantity in total.
CREATE INDEX load_line_open ON load_line (order_line_id) WHERE load_open;

CREATE TABLE load_scan (
  id           serial PRIMARY KEY,
  load_line_id int  NOT NULL REFERENCES load_line(id) ON DELETE CASCADE,
  batch_id     int  NOT NULL REFERENCES batch(id),
  qty          int  NOT NULL CHECK (qty > 0),
  scanned_by   int  NOT NULL REFERENCES app_user(id),
  scanned_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX load_scan_batch ON load_scan (batch_id);

-- ---------- Invoices (R17, R23) ----------
CREATE TABLE invoice (
  id            serial PRIMARY KEY,
  invoice_no    text NOT NULL UNIQUE,
  fy            text NOT NULL,
  invoice_date  date NOT NULL,
  load_id       int  NOT NULL REFERENCES load(id),
  store_id      int  NOT NULL REFERENCES store(id),
  -- snapshot of the store as invoiced
  store_name    text NOT NULL,
  store_address text NOT NULL,
  store_place   text NOT NULL,
  store_mobile  text NOT NULL,
  store_gstin   text NOT NULL,
  district      text NOT NULL,
  vehicle_no    text NOT NULL,
  driver_name   text NOT NULL,
  total         numeric(12, 2) NOT NULL,
  created_by    int  NOT NULL REFERENCES app_user(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invoice_order (
  invoice_id int NOT NULL REFERENCES invoice(id),
  order_id   int NOT NULL REFERENCES sales_order(id),
  PRIMARY KEY (invoice_id, order_id)
);

CREATE TABLE invoice_line (
  id            serial PRIMARY KEY,
  invoice_id    int  NOT NULL REFERENCES invoice(id),
  order_line_id int  NOT NULL REFERENCES order_line(id),
  sku_id        int  NOT NULL REFERENCES sku(id),
  manufacturer  text NOT NULL,
  item_name     text NOT NULL,
  pack          text NOT NULL,
  mrp           numeric(10, 2) NOT NULL,
  qty           int  NOT NULL CHECK (qty > 0),
  rate          numeric(10, 2) NOT NULL,
  amount        numeric(12, 2) NOT NULL
);

CREATE TABLE invoice_line_batch (
  invoice_line_id int NOT NULL REFERENCES invoice_line(id),
  batch_id        int NOT NULL REFERENCES batch(id),
  qty             int NOT NULL CHECK (qty > 0),
  PRIMARY KEY (invoice_line_id, batch_id)
);

-- ---------- Notifications (auto-reduced orders, R14) ----------
CREATE TABLE notification (
  id         serial PRIMARY KEY,
  user_id    int  NOT NULL REFERENCES app_user(id),
  message    text NOT NULL,
  order_id   int  REFERENCES sales_order(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at    timestamptz
);
CREATE INDEX notification_unread ON notification (user_id) WHERE read_at IS NULL;

INSERT INTO setting (key, value) VALUES ('invoice_footer', 'Thank you for your business.');
