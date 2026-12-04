-- Site Sheet module (one flat sheet: Site Name, Hours, Rate/hr, Ex VAT, VAT, Inc VAT, Invoice Number).
-- Purely additive: ONE new table, no existing table or row is touched.
-- Run on the TESTING project first, then on live. Safe to run more than once.
-- The same statements are also appended to schema/ledgerflow-schema.sql for new installs.

CREATE TABLE IF NOT EXISTS site_sheet_rows (
  id             text PRIMARY KEY,
  position       integer NOT NULL DEFAULT 0,
  site_name      text NOT NULL DEFAULT '',
  hours          numeric(10,2),
  rate           numeric(10,2),
  amount_ex_vat  numeric(12,2) NOT NULL DEFAULT 0,
  vat_amount     numeric(12,2) NOT NULL DEFAULT 0,
  amount_inc_vat numeric(12,2) NOT NULL DEFAULT 0,
  invoice_number text NOT NULL DEFAULT '',
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS site_sheet_rows_position_idx ON site_sheet_rows (position);
CREATE INDEX IF NOT EXISTS site_sheet_rows_invoice_idx ON site_sheet_rows (invoice_number);
