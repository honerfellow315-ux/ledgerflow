-- Follow-ups per invoice migration: run ONCE on an existing LedgerFlow database
-- (Neon SQL editor, or: psql "$DATABASE_URL" -f schema/follow-ups-per-invoice-migration.sql).
-- Safe to re-run (IF NOT EXISTS). It only ADDS one column and one table; no existing row is
-- changed. Run it AFTER schema/follow-ups-migration.sql and BEFORE the new code is deployed.
--
-- Overdue follow-ups now work on a single invoice: every chase belongs to one invoice, and
-- every invoice has its own "follow up again on" and "promised to pay on" dates.
-- Older chases (made against a whole client) keep invoice_id NULL and stay visible as history.

ALTER TABLE follow_up_contacts
  ADD COLUMN IF NOT EXISTS invoice_id text REFERENCES invoices(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS follow_up_contacts_invoice_idx
  ON follow_up_contacts (invoice_id, at DESC);

CREATE TABLE IF NOT EXISTS follow_up_invoice_state (
  invoice_id     text PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE,
  next_follow_up text,
  promised_date  text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
