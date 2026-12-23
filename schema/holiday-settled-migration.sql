-- Holiday Sheet "Mark paid". Run in the Neon SQL editor. Adds one table only; safe to run again.
CREATE TABLE IF NOT EXISTS holiday_settled (
  staff_id text NOT NULL REFERENCES payroll_staff(id) ON DELETE CASCADE,
  year     integer NOT NULL,            -- April year of the financial year
  PRIMARY KEY (staff_id, year)
);
