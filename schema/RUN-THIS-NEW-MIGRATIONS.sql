-- ============================================================================
-- LedgerFlow: the ONLY file you need to run now (Neon SQL editor).
-- It combines the two NEW migrations of this release, in the correct order:
--   1. company-access-migration.sql       (per-user company access)
--   2. follow-ups-per-invoice-migration.sql (overdue follow-ups per invoice)
--
-- Safe to run more than once (IF NOT EXISTS everywhere).
-- It only ADDS columns and tables. It never deletes or changes existing rows,
-- never drops anything. Run it BEFORE deploying the new code.
-- Requires the older follow-ups-migration.sql to have been run already
-- (it was, because the Follow-ups screen already worked).
-- ============================================================================

BEGIN;

-- ---------- 1. Company access ----------
ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_access text NOT NULL DEFAULT 'all';
ALTER TABLE users ADD COLUMN IF NOT EXISTS payroll_access text NOT NULL DEFAULT 'all';
-- existing rows now hold 'all'; from now on new users default to nothing:
ALTER TABLE users ALTER COLUMN billing_access SET DEFAULT 'selected';
ALTER TABLE users ALTER COLUMN payroll_access SET DEFAULT 'selected';

CREATE TABLE IF NOT EXISTS user_company_access (
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('billing','payroll')),
  company_id text NOT NULL,
  PRIMARY KEY (user_id, kind, company_id)
);
CREATE INDEX IF NOT EXISTS user_company_access_company_idx ON user_company_access (kind, company_id);

-- ---------- 2. Follow-ups per invoice ----------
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

COMMIT;
