-- Credit notes: same billing options as invoices (Fixed Amount / Hours x Rate / Line Items),
-- second description, and Approved / Unapproved status.
-- Run ONCE per database (Neon SQL editor, or: psql "$DATABASE_URL" -f schema/credit-note-invoice-features-migration.sql).
-- Purely additive and safe to re-run:
--   * new columns are NULLABLE or NOT NULL DEFAULT false, so every existing credit note stays exactly as it is
--     (Fixed Amount, Unapproved) and its amount / VAT / total do not change;
--   * one new table (credit_note_line_items); nothing existing is dropped, renamed or rewritten.
-- Run it on the TEST database first, check, and only then on the live one.
-- The same statements are also appended to schema/ledgerflow-schema.sql for new installs.

ALTER TABLE credit_notes ADD COLUMN IF NOT EXISTS description_2 text;
ALTER TABLE credit_notes ADD COLUMN IF NOT EXISTS hours numeric(10,2);
ALTER TABLE credit_notes ADD COLUMN IF NOT EXISTS rate numeric(12,2);
ALTER TABLE credit_notes ADD COLUMN IF NOT EXISTS approved boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS credit_note_line_items (
  id             text PRIMARY KEY,
  credit_note_id text NOT NULL REFERENCES credit_notes(id) ON DELETE CASCADE,
  description    text NOT NULL DEFAULT '',
  quantity       numeric(10,2) NOT NULL DEFAULT 1,
  unit_price     numeric(12,2) NOT NULL DEFAULT 0,
  amount_ex_vat  numeric(12,2) NOT NULL DEFAULT 0,
  order_index    integer NOT NULL DEFAULT 0,
  is_hours       boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS credit_note_line_items_note_idx ON credit_note_line_items (credit_note_id);
