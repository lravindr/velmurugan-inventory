-- Rule 41a: an Admin archives a store (closed, or not ordering) with a reason. Archived stores are hidden from
-- the store lists and can't be ordered for; their history (orders, invoices, returns) stays.
ALTER TABLE store
  ADD COLUMN archived_reason text CHECK (archived_reason IN ('CLOSED', 'NOT_ORDERING', 'OTHER')),
  ADD COLUMN archive_note    text NOT NULL DEFAULT '',
  ADD COLUMN archived_at     timestamptz,
  ADD COLUMN archived_by     int REFERENCES app_user(id);
-- Stores already marked inactive count as archived for another reason.
UPDATE store SET archived_reason = 'OTHER', archived_at = now() WHERE NOT active;
ALTER TABLE store ADD CONSTRAINT store_archived_reason CHECK (active = (archived_reason IS NULL));
