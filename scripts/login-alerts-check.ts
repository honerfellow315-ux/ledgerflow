/* eslint-disable @typescript-eslint/no-explicit-any -- test script: rows are read back untyped */
/**
 * Login alerts check. Run with: node --import tsx scripts/login-alerts-check.ts
 *  1. queue.ts (pure): what to show now, the "+N more" summary, ordering, seen keys, timing.
 *  2. The server queries on a real Postgres (PGlite, every migration applied): admin vs normal
 *     user vs user without Tasks (view), billing scope, grouping, credit, paid invoices.
 */
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import fs from "node:fs";
import * as schema from "../drizzle/schema";
import type { AlertItem, AlertKind, AlertSummary } from "../src/lib/alerts/data";
import {
  KIND_SEVERITY,
  MAX_INDIVIDUAL,
  backoffDelay,
  emptyCounts,
  emptySeen,
  londonDay,
  msUntilAfterLondonMidnight,
  nextCheckDelay,
  pickMostUrgent,
  planPopups,
  popupDelay,
  summaryTitle,
} from "../src/lib/alerts/queue";

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void | Promise<void>) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
    })
    .catch((e: unknown) => {
      failed++;
      process.exitCode = 1;
      console.log(`FAIL ${name}\n  ${(e as Error).message}`);
    });
}

/* ------------------------------------------------------------------ *
 * 1. queue.ts
 * ------------------------------------------------------------------ */

const mk = (kind: AlertKind, n: number, extra: Partial<AlertItem> = {}): AlertItem => ({
  key: `${kind}:${n}`,
  kind,
  severity: KIND_SEVERITY[kind],
  title: `${kind} ${n}`,
  detail: "detail",
  href: "/x",
  ...extra,
});

/** A summary where `items` were sent and `counts` default to the number of items per kind. */
function summaryOf(
  items: AlertItem[],
  opts: { counts?: Partial<Record<AlertKind, number>>; total?: number } = {},
): AlertSummary {
  const counts = emptyCounts();
  for (const i of items) counts[i.kind] += 1;
  for (const [k, n] of Object.entries(opts.counts ?? {})) counts[k as AlertKind] = n as number;
  return {
    sessionKey: "k",
    londonToday: "2026-12-19",
    total: opts.total ?? Object.values(counts).reduce((a, b) => a + b, 0),
    counts,
    items,
  };
}

const many = (kind: AlertKind, n: number) => Array.from({ length: n }, (_, i) => mk(kind, i + 1));

await test("0 items: nothing to show", () => {
  const plan = planPopups(summaryOf([]));
  assert.equal(plan.individual.length, 0);
  assert.equal(plan.summary, null);
  assert.deepEqual(plan.nextSeen.keys, []);
});

await test("3 items: three popups, no summary", () => {
  const plan = planPopups(summaryOf(many("task_overdue", 3)));
  assert.equal(plan.individual.length, 3);
  assert.equal(plan.summary, null);
  assert.equal(plan.nextSeen.keys.length, 3);
});

await test("exactly 6 items: six popups, no summary", () => {
  const plan = planPopups(summaryOf(many("task_overdue", 6)));
  assert.equal(plan.individual.length, 6);
  assert.equal(plan.summary, null);
});

await test("7 items: six popups then '+1 more needs attention'", () => {
  const plan = planPopups(summaryOf(many("task_overdue", 7)));
  assert.equal(plan.individual.length, MAX_INDIVIDUAL);
  assert.equal(plan.summary?.count, 1);
  assert.equal(plan.summary?.title, "+1 more needs attention");
  assert.equal(plan.summary?.description, "1 task");
  assert.equal(plan.summary?.href, "/x");
  // the 7th is marked seen too, so it can never pop up on its own later
  assert.equal(plan.nextSeen.keys.length, 7);
});

await test("1,800 items counted, 30 sent: '+1,794 more need attention'", () => {
  const s = summaryOf([...many("invoice_overdue", 20), ...many("task_overdue", 10)], {
    counts: { invoice_overdue: 1_200, task_overdue: 450, follow_up_due: 150 },
  });
  assert.equal(s.total, 1_800);
  assert.equal(s.items.length, 30);
  const plan = planPopups(s);
  assert.equal(plan.individual.length, 6);
  assert.equal(plan.summary?.count, 1_794);
  assert.equal(plan.summary?.title, "+1,794 more need attention");
  assert.equal(plan.summary?.description, "1,194 invoice alerts · 450 tasks · 150 follow-ups");
  assert.equal(plan.summary?.href, "/x"); // an invoice item's own href (largest group)
});

await test("after that, an identical re-check shows nothing (no repeat the same login)", () => {
  const s = summaryOf([...many("invoice_overdue", 20), ...many("task_overdue", 10)], {
    counts: { invoice_overdue: 1_200, task_overdue: 450, follow_up_due: 150 },
  });
  const first = planPopups(s);
  const second = planPopups(s, first.nextSeen);
  assert.equal(second.individual.length, 0);
  assert.equal(second.summary, null);
});

await test("a new item later pops up once, alone (no phantom '+1 more')", () => {
  const base = [...many("invoice_overdue", 29), ...many("task_overdue", 1)];
  const s1 = summaryOf(base, { counts: { invoice_overdue: 900 } });
  const first = planPopups(s1);
  // a new critical task appears; the top 30 shift by one, the server counts one more
  const added = mk("task_overdue", 99);
  const s2 = summaryOf([...base.slice(0, 29), added], {
    counts: { invoice_overdue: 900, task_overdue: 2 },
  });
  const next = planPopups(s2, first.nextSeen);
  assert.deepEqual(
    next.individual.map((i) => i.key),
    ["task_overdue:99"],
  );
  assert.equal(next.summary, null);
  const again = planPopups(s2, next.nextSeen);
  assert.equal(again.individual.length + (again.summary ? 1 : 0), 0);
});

await test("midnight: invoice_due_today -> invoice_overdue is a NEW key and pops once", () => {
  const before = summaryOf([mk("invoice_due_today", 1, { key: "invoice_due_today:c1" })]);
  const seen = planPopups(before).nextSeen;
  const after = summaryOf([mk("invoice_overdue", 1, { key: "invoice_overdue:c1" })]);
  const plan = planPopups(after, seen);
  assert.deepEqual(
    plan.individual.map((i) => i.key),
    ["invoice_overdue:c1"],
  );
});

await test("already-seen keys are skipped", () => {
  const items = many("task_overdue", 4);
  const plan = planPopups(summaryOf(items), { keys: [items[0]!.key, items[2]!.key], counted: {} });
  assert.deepEqual(
    plan.individual.map((i) => i.key),
    ["task_overdue:2", "task_overdue:4"],
  );
  assert.equal(plan.summary, null);
});

await test("critical first, then warning, then info; server order kept inside a severity", () => {
  const items = [
    mk("invoice_unapproved", 1),
    mk("task_due_today", 1),
    mk("task_overdue", 1),
    mk("task_due_today", 2),
    mk("invoice_overdue", 1),
    mk("task_to_verify", 1),
    mk("task_overdue", 2),
  ];
  const plan = planPopups(summaryOf(items), emptySeen(), 99);
  assert.deepEqual(
    plan.individual.map((i) => i.key),
    [
      // critical, in the order the server sent them
      "task_overdue:1",
      "invoice_overdue:1",
      "task_overdue:2",
      // warning
      "task_due_today:1",
      "task_due_today:2",
      // info
      "invoice_unapproved:1",
      "task_to_verify:1",
    ],
  );
});

await test("summary: wording, singular/plural, biggest group first, Review page", () => {
  assert.equal(summaryTitle(1), "+1 more needs attention");
  assert.equal(summaryTitle(12), "+12 more need attention");
  assert.equal(summaryTitle(1800), "+1,800 more need attention");
  // 8 sent + counted more: 12 invoice alerts, 8 tasks, 3 follow-ups hidden
  const items = [
    ...many("task_overdue", 6),
    ...Array.from({ length: 6 }, (_, i) => mk("invoice_overdue", i + 1, { href: "/follow-ups" })),
  ];
  const s = summaryOf(items, {
    counts: { invoice_overdue: 12 + 6, task_overdue: 8 + 6, follow_up_due: 3 },
  });
  const plan = planPopups(s);
  // critical items in server order: 6 tasks shown, then the invoices wait in the summary
  assert.equal(
    plan.individual.every((i) => i.kind === "task_overdue"),
    true,
  );
  assert.equal(plan.summary?.description, "18 invoice alerts · 8 tasks · 3 follow-ups");
  assert.equal(plan.summary?.count, 18 + 8 + 3);
  assert.equal(plan.summary?.href, "/follow-ups"); // invoices are the largest group
});

await test("summary Review page falls back to the default page of the biggest kind", () => {
  const plan = planPopups(summaryOf([], { counts: { task_overdue: 40, follow_up_due: 3 } }));
  assert.equal(plan.individual.length, 0);
  assert.equal(plan.summary?.count, 43);
  assert.equal(plan.summary?.href, "/tasks");
});

await test("duplicate keys in one response show only once", () => {
  const a = mk("task_overdue", 1);
  const plan = planPopups(summaryOf([a, { ...a }]));
  assert.equal(plan.individual.length, 1);
});

await test("pickMostUrgent: 30 max, critical first, kinds take turns", () => {
  const picked = pickMostUrgent({
    invoice_overdue: many("invoice_overdue", 40),
    task_overdue: many("task_overdue", 3),
    task_due_today: many("task_due_today", 5),
    task_to_verify: many("task_to_verify", 2),
  });
  assert.equal(picked.length, 30);
  assert.deepEqual(
    picked.slice(0, 6).map((i) => i.key),
    [
      "invoice_overdue:1",
      "task_overdue:1",
      "invoice_overdue:2",
      "task_overdue:2",
      "invoice_overdue:3",
      "task_overdue:3",
    ],
  );
  // all 3 overdue tasks made it although 40 overdue invoices compete
  assert.equal(picked.filter((i) => i.kind === "task_overdue").length, 3);
  // severities never go back up
  const sev = picked.map((i) => ["critical", "warning", "info"].indexOf(i.severity));
  assert.deepEqual(
    sev,
    [...sev].sort((a, b) => a - b),
  );
  // 33 critical items exist, so no warning item fits in the 30
  assert.equal(picked.filter((i) => i.severity !== "critical").length, 0);
  assert.equal(pickMostUrgent({}).length, 0);
});

await test("timing: 4 s between popups, first at once", () => {
  assert.deepEqual([0, 1, 2, 6].map(popupDelay), [0, 4_000, 8_000, 24_000]);
});

await test("timing: check delay is 5 minutes +/-20%", () => {
  assert.equal(
    nextCheckDelay(() => 0.5),
    300_000,
  );
  assert.equal(
    nextCheckDelay(() => 0),
    240_000,
  );
  assert.equal(
    nextCheckDelay(() => 1),
    360_000,
  );
  for (let i = 0; i < 200; i++) {
    const d = nextCheckDelay();
    assert.ok(d >= 240_000 && d <= 360_000);
  }
});

await test("timing: error back-off 5, 10, 20, 30, 30 minutes", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 50].map((n) => backoffDelay(n) / 60_000),
    [5, 10, 20, 30, 30, 30],
  );
});

await test("timing: 10 s after the next Europe/London midnight (GMT, BST, DST changes)", () => {
  const within = (actual: number, expected: number) =>
    assert.ok(Math.abs(actual - expected) <= 1_000, `${actual} vs ${expected}`);
  const H = 3_600_000;
  // winter: London = UTC
  within(msUntilAfterLondonMidnight(new Date("2026-12-19T12:00:00Z")), 12 * H + 10_000);
  // summer: London = UTC+1, so 12:00Z is 13:00 and midnight is 11 hours away
  within(msUntilAfterLondonMidnight(new Date("2026-07-01T12:00:00Z")), 11 * H + 10_000);
  // clocks go forward on 29 March 2026 (01:00 UTC): 23:30 on the 28th is 30 min before midnight
  within(msUntilAfterLondonMidnight(new Date("2026-03-28T23:30:00Z")), 0.5 * H + 10_000);
  // the 25 October 2026 day is 25 hours long: 00:30 BST on the 25th is 24.5 h from midnight
  within(msUntilAfterLondonMidnight(new Date("2026-10-24T23:30:00Z")), 24.5 * H + 10_000);
  // a minute after midnight: nearly a full day
  assert.equal(londonDay(new Date("2026-07-01T23:30:00Z")), "2026-07-02");
});

/* ------------------------------------------------------------------ *
 * 2. Server queries on a real Postgres (PGlite)
 * ------------------------------------------------------------------ */

// db.ts only builds a client from this URL; no connection is made in this script.
process.env["DATABASE_URL"] ||= "postgresql://test:test@localhost:5432/test";
const { loadAlertsFor, getAlertsCached, clearAlertCache, ALERT_CACHE_MS } =
  await import("../src/lib/server/loginAlerts");

const dir = new URL("../schema/", import.meta.url).pathname;
const pg = new PGlite();
const files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".sql") && !f.includes("backfill"))
  .sort((a, b) =>
    a === "ledgerflow-schema.sql" ? -1 : b === "ledgerflow-schema.sql" ? 1 : a.localeCompare(b),
  );
let pending = files;
for (let r = 0; r < 6 && pending.length; r++) {
  const next: string[] = [];
  for (const f of pending) {
    try {
      await pg.exec(fs.readFileSync(dir + f, "utf8"));
    } catch {
      try {
        await pg.exec("ROLLBACK");
      } catch {
        /* nothing to roll back */
      }
      next.push(f);
    }
  }
  pending = next;
}
if (pending.length) throw new Error("migrations failed: " + pending);
const testDb = drizzle(pg, { schema }) as any;

const TODAY = "2026-12-19";
const perms = (p: Record<string, string[]>) =>
  Object.fromEntries(
    Object.entries(p).map(([m, a]) => [m, Object.fromEntries(a.map((x) => [x, true]))]),
  );

await pg.exec(`
  INSERT INTO users (id, username, password_hash, role, permissions) VALUES
    ('u-admin', 'admin', 'x', 'admin', '{}'),
    ('u-bob',   'bob',   'x', 'user', '${JSON.stringify(perms({ invoices: ["view", "approve"], followUps: ["view"], tasks: ["view"] }))}'),
    ('u-carol', 'carol', 'x', 'user', '${JSON.stringify(perms({ invoices: ["view"], tasks: ["view"] }))}'),
    ('u-dan',   'dan',   'x', 'user', '${JSON.stringify(perms({ invoices: ["view"] }))}'),
    ('u-eve',   'eve',   'x', 'user', '{}');
  INSERT INTO companies (id, name) VALUES ('co1', 'ESSL'), ('co2', 'SPL');
  INSERT INTO clients (id, name, company_id) VALUES
    ('cA', 'Alpha Ltd', 'co1'), ('cB', 'Bravo Ltd', 'co2'),
    ('cC', 'Charlie Ltd', NULL), ('cD', 'Delta Ltd', 'co1'), ('cX', 'Deleted Ltd', 'co1');
  UPDATE clients SET deleted_at = now() WHERE id = 'cX';
  -- Alpha: A1 overdue 18 days (unapproved), A2 due today, A3 overdue but deleted
  INSERT INTO invoices (id, number, client_id, invoice_date, due_date, amount_ex_vat, approved) VALUES
    ('A1', 'INV-A1', 'cA', '2026-11-01', '2026-12-01', 100, false),
    ('A2', 'INV-A2', 'cA', '2026-12-05', '2026-12-19', 50, true),
    ('A3', 'INV-A3', 'cA', '2026-10-01', '2026-10-31', 999, true);
  UPDATE invoices SET deleted_at = now() WHERE id = 'A3';
  -- Bravo: B1 overdue 150 after a 50 part payment (unapproved)
  INSERT INTO invoices (id, number, client_id, invoice_date, due_date, amount_ex_vat, approved) VALUES
    ('B1', 'INV-B1', 'cB', '2026-11-20', '2026-12-10', 200, false);
  INSERT INTO payments (id, invoice_id, client_id, date, amount) VALUES ('pB1', 'B1', 'cB', '2026-12-12', 50);
  -- Charlie: C1 paid in full (130 paid on 100 = 30 credit), C2 overdue 30 but covered by the credit
  INSERT INTO invoices (id, number, client_id, invoice_date, due_date, amount_ex_vat, approved) VALUES
    ('C1', 'INV-C1', 'cC', '2026-11-01', '2026-12-05', 100, true),
    ('C2', 'INV-C2', 'cC', '2026-11-20', '2026-12-18', 30, true);
  INSERT INTO payments (id, invoice_id, client_id, date, amount) VALUES ('pC1', 'C1', 'cC', '2026-12-06', 130);
  -- Delta: D1 due today
  INSERT INTO invoices (id, number, client_id, invoice_date, due_date, amount_ex_vat, approved) VALUES
    ('D1', 'INV-D1', 'cD', '2026-12-01', '2026-12-19', 40, true);
  -- Deleted client with an overdue invoice
  INSERT INTO invoices (id, number, client_id, invoice_date, due_date, amount_ex_vat, approved) VALUES
    ('X1', 'INV-X1', 'cX', '2026-10-01', '2026-10-31', 500, false);
  -- Chases
  INSERT INTO follow_up_state (client_id, next_follow_up) VALUES
    ('cA', '2026-12-19'), ('cB', '2027-01-01'), ('cC', '2026-12-01');
  INSERT INTO approval_follow_up_state (client_id, next_follow_up) VALUES
    ('cA', '2026-12-18'), ('cB', '2027-02-01');
  -- Tasks
  INSERT INTO tasks (id, text, assignee_id, assignee_name, date, status) VALUES
    ('t1', 'File VAT return',      'u-bob',   'Bob',   '2026-12-10', 'todo'),
    ('t2', 'Chase supplier',       'u-carol', 'Carol', '2026-12-18', 'in_progress'),
    ('t3', 'Send statements',      'u-bob',   'Bob',   '2026-12-19', 'todo'),
    ('t4', 'Reconcile bank',       'u-bob',   'Bob',   '2026-12-15', 'completed'),
    ('t5', 'Old finished task',    'u-bob',   'Bob',   '2026-11-01', 'verified'),
    ('t6', 'Next week',            'u-carol', 'Carol', '2026-12-25', 'todo'),
    ('t7', 'Dan''s overdue task',  'u-dan',   'Dan',   '2026-12-01', 'todo');
`);

const userRow = async (id: string) => {
  const r = await pg.query<any>(`SELECT id, role, permissions FROM users WHERE id = $1`, [id]);
  return r.rows[0] as { id: string; role: "admin" | "user"; permissions: any };
};
const ALL = { all: true } as const;
const run = async (id: string, scope: any = ALL) =>
  loadAlertsFor(testDb, await userRow(id), scope, TODAY);
const keys = (r: { items: AlertItem[] }, kind?: AlertKind) =>
  r.items
    .filter((i) => !kind || i.kind === kind)
    .map((i) => i.key)
    .sort();

await test("admin: everything, tasks of every user, 'to verify' included", async () => {
  const r = await run("u-admin");
  assert.deepEqual(r.counts, {
    invoice_overdue: 2, // Alpha 100, Bravo 150 (Charlie's is covered by credit; Deleted client skipped)
    invoice_due_today: 2, // Alpha A2, Delta D1
    invoice_unapproved: 2, // Alpha, Bravo (deleted client and deleted invoice skipped)
    task_overdue: 3, // t1 Bob, t2 Carol, t7 Dan
    task_due_today: 1, // t3
    task_to_verify: 1, // t4
    follow_up_due: 1, // Alpha only (Charlie's chase date passed but nothing is overdue any more)
    approval_follow_up_due: 1, // Alpha
  });
  assert.equal(r.total, 13);
  assert.equal(r.items.length, 13);
  assert.equal(r.londonToday, TODAY);
  assert.deepEqual(keys(r, "task_overdue"), [
    "task_overdue:t1",
    "task_overdue:t2",
    "task_overdue:t7",
  ]);
  assert.deepEqual(keys(r, "invoice_overdue"), ["invoice_overdue:cA", "invoice_overdue:cB"]);
  assert.deepEqual(keys(r, "follow_up_due"), ["follow_up_due:cA:2026-12-19"]);
  assert.deepEqual(keys(r, "approval_follow_up_due"), ["approval_follow_up_due:cA:2026-12-18"]);
});

await test("grouped per client with count and money in the text", async () => {
  const r = await run("u-admin");
  const a = r.items.find((i) => i.key === "invoice_overdue:cA")!;
  assert.equal(a.title, "Alpha Ltd: 1 overdue invoice");
  assert.equal(a.detail, "£100.00 overdue, oldest 18 days");
  assert.equal(a.severity, "critical");
  assert.equal(a.href, "/follow-ups"); // an admin may open Follow-ups
  const b = r.items.find((i) => i.key === "invoice_overdue:cB")!;
  assert.equal(b.detail, "£150.00 overdue, oldest 9 days"); // partly paid: only what is left
  const due = r.items.find((i) => i.key === "invoice_due_today:cA")!;
  assert.equal(due.severity, "warning");
  assert.equal(due.detail, "£50.00 falls due today");
  const un = r.items.find((i) => i.key === "invoice_unapproved:cB")!;
  assert.equal(un.severity, "info");
  assert.equal(un.title, "Bravo Ltd: 1 unapproved invoice");
  assert.equal(un.detail, "£200.00 waiting for approval, oldest 29 days");
});

await test("admin overdue invoices link to Follow-ups; the task text names the assignee", async () => {
  const r = await run("u-admin");
  assert.equal(r.items.find((i) => i.key === "invoice_overdue:cA")!.href, "/follow-ups");
  const t = r.items.find((i) => i.key === "task_overdue:t2")!;
  assert.ok(t.detail.includes("Carol"), t.detail);
  assert.ok(t.title.includes("Chase supplier"));
});

await test("normal user with tasks: only own tasks, never 'to verify'", async () => {
  const r = await run("u-bob");
  assert.equal(r.counts.task_overdue, 1);
  assert.equal(r.counts.task_due_today, 1);
  assert.equal(r.counts.task_to_verify, 0);
  assert.deepEqual(keys(r, "task_overdue"), ["task_overdue:t1"]);
  assert.deepEqual(keys(r, "task_due_today"), ["task_due_today:t3"]);
  assert.equal(
    r.items.some((i) => i.kind === "task_to_verify"),
    false,
  );
  assert.equal(
    r.items.some((i) => i.detail.includes("Carol") || i.detail.includes("Dan")),
    false,
  );
  // Bob may approve invoices and see follow-ups: invoice side matches admin
  assert.equal(r.counts.invoice_overdue, 2);
  assert.equal(r.counts.invoice_unapproved, 2);
  assert.equal(r.counts.follow_up_due, 1);
  assert.equal(r.counts.approval_follow_up_due, 1);
  assert.equal(r.total, 2 + 2 + 2 + 1 + 1 + 1 + 1);
});

await test("user without tasks.view gets no task alerts (and no count leaks)", async () => {
  const r = await run("u-dan"); // Dan has an overdue task of his own but no Tasks (view)
  assert.equal(r.counts.task_overdue + r.counts.task_due_today + r.counts.task_to_verify, 0);
  assert.equal(
    r.items.some((i) => i.kind.startsWith("task_")),
    false,
  );
  assert.equal(r.counts.invoice_overdue, 2);
});

await test("invoices.view only: no 'unapproved', no follow-ups, overdue links to Invoices", async () => {
  const r = await run("u-carol");
  assert.equal(r.counts.invoice_unapproved, 0);
  assert.equal(r.counts.follow_up_due, 0);
  assert.equal(r.counts.approval_follow_up_due, 0);
  assert.equal(r.counts.invoice_overdue, 2);
  assert.equal(r.counts.invoice_due_today, 2);
  assert.equal(r.items.find((i) => i.key === "invoice_overdue:cA")!.href, "/invoices");
  // her own tasks only: t2 overdue; t6 is in the future
  assert.deepEqual(keys(r, "task_overdue"), ["task_overdue:t2"]);
  assert.equal(r.counts.task_due_today, 0);
});

await test("user with no permissions gets nothing at all", async () => {
  const r = await run("u-eve");
  assert.equal(r.total, 0);
  assert.equal(r.items.length, 0);
  assert.deepEqual(r.counts, emptyCounts());
});

await test("billing scope: only the selected companies; clients without a company need 'all'", async () => {
  const co1 = await run("u-bob", { all: false, ids: ["co1"] });
  assert.deepEqual(keys(co1, "invoice_overdue"), ["invoice_overdue:cA"]);
  assert.deepEqual(keys(co1, "invoice_due_today"), [
    "invoice_due_today:cA",
    "invoice_due_today:cD",
  ]);
  assert.deepEqual(keys(co1, "invoice_unapproved"), ["invoice_unapproved:cA"]);
  assert.equal(co1.counts.follow_up_due, 1);
  assert.equal(co1.counts.approval_follow_up_due, 1);
  const co2 = await run("u-bob", { all: false, ids: ["co2"] });
  assert.deepEqual(keys(co2, "invoice_overdue"), ["invoice_overdue:cB"]);
  assert.equal(co2.counts.invoice_due_today, 0);
  assert.equal(co2.counts.follow_up_due, 0); // Bravo's chase is next year
  assert.equal(co2.counts.approval_follow_up_due, 0);
  // 'selected' with no companies = nothing billing related; the own tasks are unaffected
  const none = await run("u-bob", { all: false, ids: [] });
  assert.equal(none.counts.invoice_overdue + none.counts.invoice_due_today, 0);
  assert.equal(none.counts.invoice_unapproved + none.counts.follow_up_due, 0);
  assert.equal(none.counts.approval_follow_up_due, 0);
  assert.equal(none.counts.task_overdue, 1);
  assert.equal(none.total, 2);
});

await test("paid invoices and carried-forward credit are never overdue (Charlie)", async () => {
  const r = await run("u-admin");
  assert.equal(
    r.items.some((i) => i.key.endsWith(":cC")),
    false,
  );
});

await test("the 30 item cap with a bigger total: counts cover everything", async () => {
  // 45 more overdue clients, 5 more tasks
  let sqlText = "";
  for (let n = 1; n <= 45; n++) {
    sqlText += `INSERT INTO clients (id, name, company_id) VALUES ('m${n}', 'Many ${n}', 'co1');
      INSERT INTO invoices (id, number, client_id, invoice_date, due_date, amount_ex_vat, approved)
      VALUES ('mi${n}', 'INV-M${n}', 'm${n}', '2026-11-01', '2026-12-0${(n % 9) + 1}', ${100 + n}, true);\n`;
  }
  await pg.exec(sqlText);
  const r = await run("u-admin");
  assert.equal(r.counts.invoice_overdue, 47);
  assert.equal(r.items.length, 30);
  assert.equal(r.total, 13 + 45);
  // the 3 overdue tasks still made it into the 30 although 47 overdue clients compete
  assert.equal(r.items.filter((i) => i.kind === "task_overdue").length, 3);
  // biggest first inside the invoice list
  const money = r.items
    .filter((i) => i.kind === "invoice_overdue")
    .map((i) => Number(/£([\d,.]+)/.exec(i.detail)![1]!.replace(/,/g, "")));
  assert.deepEqual(
    money,
    [...money].sort((a, b) => b - a),
  );
});

await test("per-user cache: one load per minute, failures are not kept", async () => {
  clearAlertCache();
  let loads = 0;
  const core = { londonToday: TODAY, total: 0, counts: emptyCounts(), items: [] };
  const load = async () => {
    loads++;
    return core;
  };
  const u = { id: "cache-user", role: "user" as const, permissions: {} };
  const t0 = 1_000_000;
  await getAlertsCached(u, t0, load);
  await getAlertsCached(u, t0 + 5_000, load);
  await Promise.all([getAlertsCached(u, t0 + 10_000, load), getAlertsCached(u, t0 + 20_000, load)]);
  assert.equal(loads, 1);
  await getAlertsCached(u, t0 + ALERT_CACHE_MS + 1, load);
  assert.equal(loads, 2);
  // another user has their own entry
  await getAlertsCached({ ...u, id: "other" }, t0 + 1, load);
  assert.equal(loads, 3);
  // a failure is not cached
  let tries = 0;
  const flaky = async () => {
    tries++;
    if (tries === 1) throw new Error("db down");
    return core;
  };
  const f = { ...u, id: "flaky" };
  await assert.rejects(getAlertsCached(f, t0, flaky));
  await getAlertsCached(f, t0 + 1_000, flaky);
  assert.equal(tries, 2);
});

console.log(`login-alerts-check: ${passed} passed, ${failed} failed`);
