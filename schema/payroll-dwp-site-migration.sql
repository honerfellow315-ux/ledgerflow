-- Payroll lines: DWP site hours + DWP site rate.
-- Purely additive: two NEW columns with default 0. Existing lines keep 0 in both, so their
-- Total Hours and Amount stay exactly as before.
-- Existing "units_hours" / "rate" now mean "Other site hours" / "Other site rate".
-- Safe to run more than once. Run ONCE in the Neon SQL editor (TEST project first, then live).
ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS dwp_hours numeric(10,2) NOT NULL DEFAULT 0;
ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS dwp_rate  numeric(10,2) NOT NULL DEFAULT 0;
