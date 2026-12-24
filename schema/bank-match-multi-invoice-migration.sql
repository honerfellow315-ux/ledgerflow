-- Bank Match: one bank payment can cover several invoices. Adds a column only; no data changes.
ALTER TABLE bank_lines ADD COLUMN IF NOT EXISTS invoice_ids jsonb NOT NULL DEFAULT '[]'::jsonb;
