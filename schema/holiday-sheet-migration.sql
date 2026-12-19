-- Holiday Sheet module: hand-entered balance (pending) hours per guard per month.
-- Purely additive: ONE new table, no existing table or row is touched.
-- Paid holiday hours and the uniform paid month are read live from the payroll sheets,
-- so nothing about them is stored here. Safe to run more than once.
-- The same statements are also appended to schema/ledgerflow-schema.sql for new installs.

CREATE TABLE IF NOT EXISTS holiday_balances (
  staff_id   text NOT NULL REFERENCES payroll_staff(id) ON DELETE CASCADE,
  month      text NOT NULL,                       -- yyyy-mm
  hours      numeric(10,2) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, month)
);
CREATE INDEX IF NOT EXISTS holiday_balances_month_idx ON holiday_balances (month);
