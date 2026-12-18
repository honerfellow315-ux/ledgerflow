/* eslint-disable @typescript-eslint/no-explicit-any -- test script: rows are read back untyped */
/* Company access check: real Postgres (PGlite). Covers the migration (twice, existing users
 * become 'all'), admin/all/selected/none scopes, NULL company handling and scopeSql output.
 * Run: node --import tsx scripts/company-access-check.ts */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { PgDialect } from "drizzle-orm/pg-core";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as schema from "../drizzle/schema";

// companyScope imports the app db module, which only needs a URL to exist (no connection is made).
process.env["DATABASE_URL"] ??= "postgresql://check:check@localhost/check";
const { scopeForWith, scopeAllows, assertScopeAllows, scopeSql } =
  await import("../src/lib/server/companyScope");

const dir = new URL("../schema/", import.meta.url).pathname;
const pg = new PGlite();
await pg.exec(fs.readFileSync(dir + "ledgerflow-schema.sql", "utf8"));

// Existing users before the migration.
await pg.exec(
  `INSERT INTO users (id, username, password_hash, role) VALUES ('old1','old','x','user'), ('adm','boss','x','admin')`,
);
const migration = fs.readFileSync(dir + "company-access-migration.sql", "utf8");
await pg.exec(migration);
await pg.exec(migration); // safe to re-run

const db = drizzle(pg, { schema }) as any;
let passed = 0;
const ok = (c: boolean, m: string) => {
  if (c) passed++;
  else {
    console.log("FAIL " + m);
    process.exitCode = 1;
  }
};

const [old] = await db.select().from(schema.users).where(eq(schema.users.id, "old1"));
ok(old.billingAccess === "all" && old.payrollAccess === "all", "existing users become 'all'");

await db.insert(schema.users).values({ id: "new1", username: "newbie", passwordHash: "x" });
const [fresh] = await db.select().from(schema.users).where(eq(schema.users.id, "new1"));
ok(
  fresh.billingAccess === "selected" && fresh.payrollAccess === "selected",
  "new users default to 'selected'",
);

await db.insert(schema.users).values({
  id: "sel1",
  username: "sel",
  passwordHash: "x",
  billingAccess: "selected",
  payrollAccess: "all",
});
await db.insert(schema.userCompanyAccess).values([
  { userId: "sel1", kind: "billing", companyId: "c1" },
  { userId: "sel1", kind: "billing", companyId: "c2" },
  { userId: "sel1", kind: "payroll", companyId: "p9" },
]);

const user = (id: string) => ({ id, role: "user" as const });
const admin = { id: "adm", role: "admin" as const };

// Admin => all, even with a selected row and without touching the access table.
await db.update(schema.users).set({ billingAccess: "selected" }).where(eq(schema.users.id, "adm"));
ok((await scopeForWith(db, admin, "billing")).all === true, "admin => all");
ok((await scopeForWith(db, user("old1"), "billing")).all === true, "user with 'all' => all");
const selB = await scopeForWith(db, user("sel1"), "billing");
ok(!selB.all && selB.ids.sort().join() === "c1,c2", "selected billing ids");
ok((await scopeForWith(db, user("sel1"), "payroll")).all === true, "payroll mode is independent");
await db.update(schema.users).set({ payrollAccess: "selected" }).where(eq(schema.users.id, "sel1"));
const selP = await scopeForWith(db, user("sel1"), "payroll");
ok(!selP.all && selP.ids.join() === "p9", "kinds do not mix");
const none = await scopeForWith(db, user("new1"), "billing");
ok(!none.all && none.ids.length === 0, "selected with none => nothing");
const ghost = await scopeForWith(db, user("missing"), "billing");
ok(!ghost.all && ghost.ids.length === 0, "unknown user fails closed");

// scopeAllows / assertScopeAllows
ok(
  scopeAllows({ all: true }, null) && scopeAllows({ all: true }, "x"),
  "all allows anything incl. NULL",
);
ok(
  !scopeAllows(selB, null) && !scopeAllows(selB, undefined),
  "NULL company never matches unless all",
);
ok(scopeAllows(selB, "c1") && !scopeAllows(selB, "c3"), "ids match exactly");
let status = 0;
try {
  assertScopeAllows(selB, "c3");
} catch (e) {
  status = (e as Response).status;
}
ok(status === 403, "assertScopeAllows throws 403");
assertScopeAllows(selB, "c2");

// scopeSql output
const d = new PgDialect();
ok(scopeSql({ all: true }, schema.clients.companyId) === undefined, "scopeSql all => undefined");
ok(
  d.sqlToQuery(scopeSql({ all: false, ids: [] }, schema.clients.companyId)!).sql === "false",
  "scopeSql empty => false",
);
const q = d.sqlToQuery(
  scopeSql({ all: false, ids: ["c1", "x'); DROP TABLE users;--"] }, schema.clients.companyId)!,
);
ok(
  /"company_id" in \(\$1, \$2\)/.test(q.sql) && !q.sql.includes("DROP"),
  "scopeSql uses parameters",
);
ok(q.params.length === 2, "scopeSql params");

// End to end against the clients table: only allowed clients, NULL excluded.
await db.insert(schema.companies).values([
  { id: "c1", name: "ESSL" },
  { id: "c2", name: "SPL" },
  { id: "c3", name: "Other" },
]);
await db.insert(schema.clients).values([
  { id: "k1", name: "A", companyId: "c1" },
  { id: "k2", name: "B", companyId: "c3" },
  { id: "k3", name: "C", companyId: null },
]);
const seen = async (s: any) =>
  (
    await db
      .select({ id: schema.clients.id })
      .from(schema.clients)
      .where(scopeSql(s, schema.clients.companyId))
  )
    .map((r: any) => r.id)
    .sort()
    .join();
ok((await seen(selB)) === "k1", "selected scope filters clients");
ok((await seen({ all: false, ids: [] })) === "", "empty scope returns no clients");
ok((await seen({ all: true })) === "k1,k2,k3", "all scope returns every client incl. NULL company");

// Cascade: deleting a user removes access rows.
await db.delete(schema.users).where(eq(schema.users.id, "sel1"));
const left = await db.execute(sql`SELECT count(*)::int AS n FROM user_company_access`);
ok((left.rows[0] as any).n === 0, "access rows cascade with the user");

assert.ok(passed > 0);
if (process.exitCode) throw new Error("company access check failed");
console.log(
  `PASS: ${passed} company access checks (migration twice, scopes, NULL company, scopeSql).`,
);
