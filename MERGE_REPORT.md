# MERGE REPORT (merge + wire-up only)

## Run order
1. Run `schema/company-access-migration.sql` on the database first (safe to re-run).
2. Extract this zip over the project root, run `npm install`, then `npm run typecheck`, `npm run lint`, `npm test`.
3. Deploy.

## Existing files changed
| File | Change |
| --- | --- |
| drizzle/schema.ts | Agent 1: billingAccess/payrollAccess columns, userCompanyAccess table (+19 lines) |
| src/routes/users.index.tsx | Agent 2: Company access column, icon and dialog (+17 lines) |
| src/components/app/AppShell.tsx | Company Stats nav item (Insight group), `<NotificationPopups />` mounted once, ChartColumn icon import, "/company-stats" in NavPath (+5 lines) |
| src/routeTree.gen.ts | `/company-stats/` route added by hand (same pattern the generator writes) |
| package.json | `test` script: appended company-access-check and login-alerts-check |

## Not done / not verified
- Step 3 of the Agent 6 brief (company scope enforcement across the existing server code) was NOT done. Only Company Stats and login alerts use the scope today.
- npm install was not possible here, so typecheck, lint and tests were NOT run. Only a static import/export check was done (0 problems).
- routeTree.gen.ts was edited by hand. Running `npm run dev` or `npm run build` once will regenerate it.
