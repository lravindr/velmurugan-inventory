-- Milestone 1: inventory foundation.
-- Rule numbers (R#) refer to docs/business-rules.md.

CREATE TABLE app_user (
  id            serial PRIMARY KEY,
  full_name     text NOT NULL,
  username      text UNIQUE,
  phone         text UNIQUE,
  password_hash text,
  role          text NOT NULL CHECK (role IN ('SUPER_ADMIN', 'SALES_ADMIN', 'EMPLOYEE')),
  is_sales_rep  boolean NOT NULL DEFAULT false,
  is_warehouse  boolean NOT NULL DEFAULT false,
  active        boolean NOT NULL DEFAULT true,  -- leavers are deactivated, never deleted (R39)
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (role <> 'EMPLOYEE' OR is_sales_rep OR is_warehouse)
);

CREATE TABLE user_session (
  id         text PRIMARY KEY,
  user_id    int NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE setting (
  key   text PRIMARY KEY,
  value text NOT NULL
);

INSERT INTO setting (key, value) VALUES
  ('company_name', 'VELMURUGAN AGENCIES'),
  ('company_tagline', 'A Distribution So Desirable'),
  ('address1', ''),
  ('address2', 'KADATHUR'),
  ('place', 'DHARMAPURI, TAMILNADU'),
  ('pin', ''),
  ('contact', ''),
  ('number_prefix', 'VA'),
  ('near_expiry_days', '60'),
  ('stale_order_days', '7');

-- Gap-free document numbers per financial year (R23, R24).
CREATE TABLE number_series (
  series  text NOT NULL,
  fy      text NOT NULL,
  last_no int  NOT NULL DEFAULT 0,
  PRIMARY KEY (series, fy)
);

CREATE TABLE audit_log (
  id        bigserial PRIMARY KEY,
  user_id   int REFERENCES app_user(id),
  action    text NOT NULL,
  entity    text NOT NULL,
  entity_id text,
  details   jsonb,
  at        timestamptz NOT NULL DEFAULT now()
);

-- Stores (R0)
CREATE TABLE district (
  id     serial PRIMARY KEY,
  name   text NOT NULL UNIQUE,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE area (
  id          serial PRIMARY KEY,
  district_id int NOT NULL REFERENCES district(id),
  name        text NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  UNIQUE (district_id, name)
);

CREATE TABLE store (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  address     text NOT NULL DEFAULT '',
  place       text NOT NULL DEFAULT '',
  pin         text NOT NULL DEFAULT '',
  district_id int  NOT NULL REFERENCES district(id),
  area_id     int  NOT NULL REFERENCES area(id),
  mobile      text NOT NULL DEFAULT '',
  gstin       text NOT NULL DEFAULT '',
  rate_tier   smallint NOT NULL DEFAULT 1 CHECK (rate_tier IN (1, 2, 3)),
  distance    text NOT NULL DEFAULT 'NEAR' CHECK (distance IN ('NEAR', 'FAR')),
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX store_district_area ON store (district_id, area_id);

-- Items and SKUs (item + MRP), rates at SKU level (R20)
CREATE TABLE manufacturer (
  id     serial PRIMARY KEY,
  name   text NOT NULL UNIQUE,
  active boolean NOT NULL DEFAULT true
);

CREATE TABLE item (
  id              serial PRIMARY KEY,
  manufacturer_id int  NOT NULL REFERENCES manufacturer(id),
  name            text NOT NULL,
  unit            text NOT NULL DEFAULT 'BOX',
  content         text NOT NULL DEFAULT '',
  item_group      text NOT NULL DEFAULT '',
  min_stock       int CHECK (min_stock >= 0),
  active          boolean NOT NULL DEFAULT true,
  UNIQUE (manufacturer_id, name)
);

CREATE TABLE sku (
  id           serial PRIMARY KEY,
  item_id      int NOT NULL REFERENCES item(id),
  mrp          numeric(10, 2) NOT NULL CHECK (mrp > 0),
  r1           numeric(10, 2) CHECK (r1 > 0),
  r2           numeric(10, 2) CHECK (r2 > 0),
  r3           numeric(10, 2) CHECK (r3 > 0),
  rates_set_at timestamptz,
  rates_set_by int REFERENCES app_user(id),
  UNIQUE (item_id, mrp),
  CHECK ((r1 IS NULL) = (r2 IS NULL) AND (r2 IS NULL) = (r3 IS NULL))
);

-- Receiving (R27-R30)
CREATE TABLE receipt (
  id                    serial PRIMARY KEY,
  receipt_no            text NOT NULL UNIQUE,
  receipt_date          date NOT NULL,
  manufacturer_id       int  REFERENCES manufacturer(id),  -- null for opening stock
  vehicle_no            text NOT NULL DEFAULT '',
  supplier_invoice_no   text,
  supplier_invoice_date date,
  is_opening            boolean NOT NULL DEFAULT false,
  created_by            int NOT NULL REFERENCES app_user(id),
  created_at            timestamptz NOT NULL DEFAULT now()
);

CREATE SEQUENCE barcode_seq START 1000001;

CREATE TABLE batch (
  id             serial PRIMARY KEY,
  sku_id         int  NOT NULL REFERENCES sku(id),
  receipt_id     int  NOT NULL REFERENCES receipt(id),
  barcode        text NOT NULL UNIQUE,
  expiry_month   date NOT NULL CHECK (extract(day FROM expiry_month) = 1),
  cost_per_box   numeric(10, 2) CHECK (cost_per_box >= 0),  -- entered by admins; hidden from others (R19)
  received_qty   int  NOT NULL CHECK (received_qty > 0),
  -- Cached balances; always equal to the ledger sums (checked by /api/integrity).
  sellable_qty   int  NOT NULL CHECK (sellable_qty >= 0),
  inspection_qty int  NOT NULL DEFAULT 0 CHECK (inspection_qty >= 0),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX batch_sku ON batch (sku_id);

CREATE TABLE stock_ledger (
  id         bigserial PRIMARY KEY,
  batch_id   int  NOT NULL REFERENCES batch(id),
  bucket     text NOT NULL CHECK (bucket IN ('SELLABLE', 'INSPECTION')),
  qty_change int  NOT NULL CHECK (qty_change <> 0),
  reason     text NOT NULL CHECK (reason IN ('RECEIPT', 'OPENING', 'LOAD_OUT', 'RETURN_GOOD',
                 'RETURN_INSPECTION', 'ADJUSTMENT', 'WRITE_OFF', 'RESTORE')),
  ref_type   text,
  ref_id     int,
  note       text,
  user_id    int NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_ledger_batch ON stock_ledger (batch_id, id);

-- Stock adjustments, Super Admin only (R9, R11)
CREATE TABLE adjustment (
  id         serial PRIMARY KEY,
  batch_id   int  NOT NULL REFERENCES batch(id),
  qty_change int  NOT NULL CHECK (qty_change <> 0),
  reason     text NOT NULL CHECK (reason IN ('DAMAGED', 'EXPIRED', 'COUNT_CORRECTION', 'OTHER')),
  note       text NOT NULL DEFAULT '',
  user_id    int  NOT NULL REFERENCES app_user(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Pending inspection (R16, R37). Filled by returns in Milestone 3.
CREATE TABLE inspection_item (
  id          serial PRIMARY KEY,
  sku_id      int  NOT NULL REFERENCES sku(id),
  batch_id    int  REFERENCES batch(id),  -- null when the barcode was unknown
  qty         int  NOT NULL CHECK (qty > 0),
  source      text NOT NULL CHECK (source IN ('RETURN', 'RETURN_UNKNOWN_BARCODE')),
  source_ref  int,
  status      text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'RESTORED', 'WRITTEN_OFF')),
  resolved_by int REFERENCES app_user(id),
  resolved_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- A batch is sellable through the last day of its expiry month (design A1).
CREATE FUNCTION batch_is_expired(expiry_month date) RETURNS boolean
  LANGUAGE sql STABLE AS
  $$ SELECT expiry_month < date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata'))::date $$;

-- Reserved quantity per SKU. Orders arrive in Milestone 2; this view is replaced then.
CREATE VIEW sku_reserved AS
  SELECT id AS sku_id, 0::int AS reserved_qty FROM sku;

CREATE VIEW sku_stock AS
  SELECT s.id AS sku_id,
         coalesce(sum(b.sellable_qty) FILTER (WHERE NOT batch_is_expired(b.expiry_month)), 0)::int AS physical_qty,
         coalesce(sum(b.sellable_qty) FILTER (WHERE batch_is_expired(b.expiry_month)), 0)::int AS expired_qty,
         -- includes unknown-barcode returns, which have no batch
         (SELECT coalesce(sum(i.qty), 0)::int FROM inspection_item i
           WHERE i.sku_id = s.id AND i.status = 'PENDING') AS inspection_qty,
         r.reserved_qty
    FROM sku s
    JOIN sku_reserved r ON r.sku_id = s.id
    LEFT JOIN batch b ON b.sku_id = s.id
   GROUP BY s.id, r.reserved_qty;
