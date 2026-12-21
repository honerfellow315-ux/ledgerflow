-- Invoice process status + hand-entered holiday paid hours.
-- Only ADDS one column and one table. Safe to run more than once.
-- Run in the Neon SQL editor BEFORE deploying the new code.

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS process_status text;

CREATE TABLE IF NOT EXISTS holiday_paid_entries (
  staff_id   text NOT NULL REFERENCES payroll_staff(id) ON DELETE CASCADE,
  company_id text NOT NULL REFERENCES payroll_companies(id) ON DELETE CASCADE,
  month      text NOT NULL,                       -- yyyy-mm
  hours      numeric(10,2) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, company_id, month)
);
