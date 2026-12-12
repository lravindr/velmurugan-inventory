-- Rule 11a: Sales Admins propose R1/R2/R3 changes; a Super Admin approves or rejects them.
-- A Super Admin's own edits apply directly. Nothing changes on the SKU until approval.

CREATE TABLE rate_request (
  id            serial PRIMARY KEY,
  sku_id        int  NOT NULL REFERENCES sku(id),
  r1            numeric(12, 2) NOT NULL,
  r2            numeric(12, 2) NOT NULL,
  r3            numeric(12, 2) NOT NULL,
  -- the SKU's rates when proposed, so the approver sees what is being changed
  old_r1        numeric(12, 2),
  old_r2        numeric(12, 2),
  old_r3        numeric(12, 2),
  status        text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
  requested_by  int  NOT NULL REFERENCES app_user(id),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  decided_by    int  REFERENCES app_user(id),
  decided_at    timestamptz,
  reject_reason text NOT NULL DEFAULT '',
  CONSTRAINT rate_request_order CHECK (r1 >= r2 AND r2 >= r3 AND r3 > 0)
);

-- At most one open proposal per item + MRP; a new proposal replaces the pending one.
CREATE UNIQUE INDEX rate_request_one_pending ON rate_request (sku_id) WHERE status = 'PENDING';
CREATE INDEX rate_request_status ON rate_request (status, requested_at);
