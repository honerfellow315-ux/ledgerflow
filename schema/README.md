# Database schema

- To see what a database is missing: paste `CHECK-DATABASE.sql` into the Neon SQL editor and run it. It only reads. It says "ALL OK" or lists every missing item and the file that creates it.
- Existing database (Neon): run `RUN-THIS-NEW-MIGRATIONS.sql` once, before deploying the new code. It is safe to re-run and never deletes data.
- All other `*-migration.sql` files were applied earlier. They are kept as history. Every file is safe to run again, but only run one if `CHECK-DATABASE.sql` names it.
- `ledgerflow-schema.sql` is the base schema (tables, indexes, triggers) and is also used by the tests.
