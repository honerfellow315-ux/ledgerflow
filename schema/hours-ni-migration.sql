CREATE TABLE IF NOT EXISTS hours_ni_months (
  month      text PRIMARY KEY,
  data       jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
