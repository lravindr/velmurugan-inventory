-- Five personas, one per user (R10): Super Admin, Admin, Sales Rep, Receiving Agent, Delivery Agent.
-- Replaces SALES_ADMIN / EMPLOYEE + is_sales_rep / is_warehouse flags. A former Warehouse employee becomes a
-- Receiving Agent (the old role did receiving and loading; loading now belongs to the Delivery Agent).

ALTER TABLE app_user DROP CONSTRAINT app_user_role_check;
ALTER TABLE app_user DROP CONSTRAINT app_user_check;
UPDATE app_user SET role = CASE
    WHEN role = 'SALES_ADMIN' THEN 'ADMIN'
    WHEN role = 'EMPLOYEE' AND is_sales_rep THEN 'SALES_REP'
    WHEN role = 'EMPLOYEE' THEN 'RECEIVING_AGENT'
    ELSE role END;
ALTER TABLE app_user ADD CONSTRAINT app_user_role_check
  CHECK (role IN ('SUPER_ADMIN', 'ADMIN', 'SALES_REP', 'RECEIVING_AGENT', 'DELIVERY_AGENT'));
ALTER TABLE app_user DROP COLUMN is_sales_rep, DROP COLUMN is_warehouse;

-- Loading: the Delivery Note suggests the oldest batches; scanning a different batch of the same item + MRP
-- is allowed and recorded as a swap (R36a).
ALTER TABLE load_scan ADD COLUMN swapped_from_batch_id int REFERENCES batch(id);
