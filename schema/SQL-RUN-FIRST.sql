-- Run this once on the database BEFORE deploying the code.
ALTER TABLE subcontract_entries ALTER COLUMN client_id DROP NOT NULL;
ALTER TABLE subcontract_entries
  ADD COLUMN IF NOT EXISTS company_id text REFERENCES companies(id) ON DELETE CASCADE;
