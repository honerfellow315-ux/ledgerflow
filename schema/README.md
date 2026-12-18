# Database schema

- Existing database (Neon): run ONLY `RUN-THIS-NEW-MIGRATIONS.sql` once, before deploying. It is safe to re-run and never deletes data.
- All other `*-migration.sql` files were already applied earlier. Do not run them again. They are kept as history.
- `ledgerflow-schema.sql` is the base schema used by the tests.
