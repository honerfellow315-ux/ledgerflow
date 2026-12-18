-- Company access migration: run ONCE on an existing LedgerFlow database
-- (Neon SQL editor, or: psql "$DATABASE_URL" -f schema/company-access-migration.sql).
-- Safe to re-run (IF NOT EXISTS). It only ADDS two columns to users and one new table;
-- no existing row is changed. Run it BEFORE the new code is deployed.
--
-- Existing users end up with 'all' (they keep seeing everything). Users created
-- afterwards default to 'selected' with no companies, i.e. they see nothing until
-- an admin grants access.

ALTER TABLE users ADD COLUMN IF NOT EXISTS billing_access text NOT NULL DEFAULT 'all';
ALTER TABLE users ADD COLUMN IF NOT EXISTS payroll_access text NOT NULL DEFAULT 'all';
-- existing rows now hold 'all'; from now on new users default to nothing:
ALTER TABLE users ALTER COLUMN billing_access SET DEFAULT 'selected';
ALTER TABLE users ALTER COLUMN payroll_access SET DEFAULT 'selected';

-- Allowed company ids for users on 'selected'. company_id has no foreign key because
-- it points to companies (kind = 'billing') or payroll_companies (kind = 'payroll').
CREATE TABLE IF NOT EXISTS user_company_access (
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('billing','payroll')),
  company_id text NOT NULL,
  PRIMARY KEY (user_id, kind, company_id)
);
CREATE INDEX IF NOT EXISTS user_company_access_company_idx ON user_company_access (kind, company_id);
