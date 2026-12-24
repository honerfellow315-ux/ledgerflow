-- Bank Match categories. Run in the Neon SQL editor AFTER bank-match-migration.sql and
-- BEFORE deploying the new code. Adds one table and one column; safe to run again.
CREATE TABLE IF NOT EXISTS bank_categories (
  id   text PRIMARY KEY,
  name text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS bank_categories_name_uq ON bank_categories (lower(name));
ALTER TABLE bank_lines
  ADD COLUMN IF NOT EXISTS category_id text REFERENCES bank_categories(id) ON DELETE SET NULL;
-- Remembered payee -> category, applied automatically to the next uploads.
CREATE TABLE IF NOT EXISTS bank_category_rules (
  payee_key   text PRIMARY KEY,
  category_id text NOT NULL REFERENCES bank_categories(id) ON DELETE CASCADE
);
