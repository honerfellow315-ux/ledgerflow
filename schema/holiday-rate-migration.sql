-- Hourly rate typed on the Holiday Sheet. Run in the Neon SQL editor. Safe to run more than once.
CREATE TABLE IF NOT EXISTS holiday_rates (
  staff_id   text PRIMARY KEY REFERENCES payroll_staff(id) ON DELETE CASCADE,
  rate       numeric(10,2) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
