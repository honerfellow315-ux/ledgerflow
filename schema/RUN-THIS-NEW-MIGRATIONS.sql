-- ============================================================================
-- LedgerFlow: the ONLY file you need to run now (Neon SQL editor).
-- It combines the two NEW migrations of this release, in the correct order:
--   1. company-access-migration.sql       (per-user company access)
--   2. follow-ups-per-invoice-migration.sql (overdue follow-ups per invoice)
--   3. approval follow-ups per invoice (Approval Follow-ups screen, one row per invoice)
--   4. holiday_balances (Holiday Sheet, hand-entered balances)
--
-- Safe to run more than once (IF NOT EXISTS everywhere).
-- It only ADDS columns and tables. It never deletes or changes existing rows,
-- never drops anything. Run it BEFORE deploying the new code.
-- Requires the older follow-ups-migration.sql and approval-follow-ups-migration.sql to have
-- been run already (they were, because both Follow-ups screens already worked).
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

-- ---------- 3. Approval follow-ups per invoice ----------
ALTER TABLE approval_follow_up_contacts
  ADD COLUMN IF NOT EXISTS invoice_id text REFERENCES invoices(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS approval_follow_up_contacts_invoice_idx
  ON approval_follow_up_contacts (invoice_id, at DESC);

CREATE TABLE IF NOT EXISTS approval_follow_up_invoice_state (
  invoice_id     text PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE,
  next_follow_up text,
  promised_date  text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- Keep the dates already set for a client: copy them onto that client's invoices that are
-- still unapproved (only adds rows, never overwrites one).
INSERT INTO approval_follow_up_invoice_state (invoice_id, next_follow_up, promised_date)
SELECT i.id, s.next_follow_up, s.promised_date
FROM approval_follow_up_state s
JOIN invoices i ON i.client_id = s.client_id AND i.deleted_at IS NULL AND i.approved = false
WHERE s.next_follow_up IS NOT NULL OR s.promised_date IS NOT NULL
ON CONFLICT (invoice_id) DO NOTHING;

-- ---------- 4. Holiday Sheet (hand-entered balances) ----------
CREATE TABLE IF NOT EXISTS holiday_balances (
  staff_id   text NOT NULL REFERENCES payroll_staff(id) ON DELETE CASCADE,
  month      text NOT NULL,
  hours      numeric(10,2) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, month)
);
CREATE INDEX IF NOT EXISTS holiday_balances_month_idx ON holiday_balances (month);

-- ---------- 5. Invoice process status + holiday paid entries ----------
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS process_status text;

CREATE TABLE IF NOT EXISTS holiday_paid_entries (
  staff_id   text NOT NULL REFERENCES payroll_staff(id) ON DELETE CASCADE,
  company_id text NOT NULL REFERENCES payroll_companies(id) ON DELETE CASCADE,
  month      text NOT NULL,                       -- yyyy-mm
  hours      numeric(10,2) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, company_id, month)
);

COMMIT;
