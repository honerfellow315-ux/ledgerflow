/**
 * Overdue Follow-ups server functions.
 *  - Seeing the list needs Follow-ups (view) and Invoices (view), because it shows invoice amounts.
 *  - Logging a chase needs Follow-ups (create).
 * Nothing is emailed. The overdue figures are worked out on the server (src/lib/server/followUps.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../server/db";
import { requirePermission } from "../server/auth";
import { recordActivity } from "../server/activity";
import { uid } from "../server/id";
import { round2 } from "../ledger/calc";
import { isRealDay } from "../tasks/rules";
import { loadOverdue } from "../server/followUps";
import { METHODS, type Contact, type InvoiceFollowUp, type OverdueRow } from "../followUps/data";

async function requireFollowUpAccess() {
  await requirePermission("invoices", "view");
  return requirePermission("followUps", "view");
}

const URGENCY = { overdue: 0, today: 1, none: 2, later: 3 } as const;

export type FollowFilter = "all" | "due" | "promised" | "never";

export interface FollowUpPage {
  today: string;
  rows: OverdueRow[];
  total: number;
  page: number;
  pageSize: number;
  summary: {
    overdue: number;
    invoices: number;
    clients: number;
    due: number;
    promised: number;
    never: number;
    buckets: number[];
  };
}

/** The list has one row per overdue invoice, so every invoice is chased on its own. */
export const listFollowUps = createServerFn({ method: "GET" })
  .validator(
    z.object({
      filter: z.enum(["all", "due", "promised", "never"]).default("all"),
      search: z.string().trim().max(80).default(""),
      page: z.number().int().min(1).max(10000).default(1),
      pageSize: z.number().int().min(5).max(100).default(50),
    }),
  )
  .handler(async ({ data }): Promise<FollowUpPage> => {
    await requireFollowUpAccess();
    const set = await loadOverdue();
    const all = set.rows;

    const needle = data.search.toLowerCase();
    const filtered = all
      .filter((r) => {
        if (data.filter === "due") return r.state === "overdue" || r.state === "today";
        if (data.filter === "promised") return r.promisedDate !== null;
        if (data.filter === "never") return r.contactCount === 0;
        return true;
      })
      .filter((r) => (needle ? `${r.client} ${r.number}`.toLowerCase().includes(needle) : true))
      .sort(
        (a, b) =>
          URGENCY[a.state] - URGENCY[b.state] ||
          b.daysLate - a.daysLate ||
          a.client.localeCompare(b.client) ||
          a.number.localeCompare(b.number),
      );

    const start = (data.page - 1) * data.pageSize;
    return {
      today: set.today,
      rows: filtered.slice(start, start + data.pageSize),
      total: filtered.length,
      page: data.page,
      pageSize: data.pageSize,
      summary: {
        overdue: round2(all.reduce((a, r) => a + r.overdue, 0)),
        invoices: all.length,
        clients: set.clientCount,
        due: all.filter((r) => r.state === "overdue" || r.state === "today").length,
        promised: all.filter((r) => r.promisedDate !== null).length,
        never: all.filter((r) => r.contactCount === 0).length,
        buckets: set.buckets,
      },
    };
  });

/** One invoice: its details and its contact history (latest 100). */
export const getInvoiceFollowUp = createServerFn({ method: "POST" })
  .validator(z.object({ invoiceId: z.string().min(1).max(100) }))
  .handler(async ({ data }): Promise<InvoiceFollowUp> => {
    await requireFollowUpAccess();
    const found = await db.execute(
      sql`SELECT client_id FROM invoices WHERE id = ${data.invoiceId} AND deleted_at IS NULL LIMIT 1`,
    );
    const clientId = (found.rows[0] as { client_id: string } | undefined)?.client_id;
    if (!clientId) throw new Error("That invoice no longer exists.");
    const set = await loadOverdue(clientId);
    const r = set.rows.find((x) => x.id === data.invoiceId);
    if (!r) throw new Error("This invoice is not overdue any more.");
    // This invoice's own chases, plus older chases made against the whole client.
    const res = await db.execute(sql`
      SELECT id, at, method, note, by_name, (invoice_id IS NULL) AS earlier
      FROM follow_up_contacts
      WHERE invoice_id = ${data.invoiceId} OR (invoice_id IS NULL AND client_id = ${clientId})
      ORDER BY at DESC LIMIT 100`);
    const contacts: Contact[] = (
      res.rows as {
        id: string;
        at: Date | string;
        method: string;
        note: string;
        by_name: string;
        earlier: boolean;
      }[]
    ).map((c) => ({
      id: c.id,
      at: new Date(c.at).toISOString(),
      method: c.method,
      note: c.note,
      by: c.by_name,
      ...(c.earlier ? { earlier: true } : {}),
    }));
    return {
      id: r.id,
      clientId: r.clientId,
      client: r.client,
      number: r.number,
      dueDate: r.dueDate,
      overdue: r.overdue,
      daysLate: r.daysLate,
      contacts,
      contactCount: r.contactCount,
    };
  });

const day = z.string().refine(isRealDay, "That is not a real date.");

/** Saves one chase of ONE invoice and where that invoice stands now (next chase, promised date). */
export const logFollowUp = createServerFn({ method: "POST" })
  .validator(
    z.object({
      invoiceId: z.string().min(1).max(100),
      method: z.string().refine((m) => METHODS.includes(m), "Choose how you chased."),
      note: z.string().trim().min(1, "Write what happened.").max(2000),
      /** null = no promise (clears an old one). */
      promisedDate: day.nullable(),
      nextFollowUp: day.nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const actor = await requirePermission("followUps", "create");
    const found = await db.execute(sql`
      SELECT i.number, i.client_id, c.name AS client
      FROM invoices i JOIN clients c ON c.id = i.client_id
      WHERE i.id = ${data.invoiceId} AND i.deleted_at IS NULL AND c.deleted_at IS NULL LIMIT 1`);
    const inv = found.rows[0] as { number: string; client_id: string; client: string } | undefined;
    if (!inv) throw new Error("That invoice no longer exists.");
    const id = uid("fu");
    const who = actor.displayName || actor.username;
    await db.execute(sql`
      INSERT INTO follow_up_contacts (id, client_id, invoice_id, method, note, by_id, by_name)
      VALUES (${id}, ${inv.client_id}, ${data.invoiceId}, ${data.method}, ${data.note}, ${actor.id}, ${who})`);
    await db.execute(sql`
      INSERT INTO follow_up_invoice_state (invoice_id, next_follow_up, promised_date, updated_at)
      VALUES (${data.invoiceId}, ${data.nextFollowUp}, ${data.promisedDate}, now())
      ON CONFLICT (invoice_id) DO UPDATE
        SET next_follow_up = EXCLUDED.next_follow_up, promised_date = EXCLUDED.promised_date, updated_at = now()`);

    // Keep the client-level dates (used by the login pop-ups) in step: the earliest date among the
    // client's invoices that are still overdue.
    const set = await loadOverdue(inv.client_id);
    const mine = set.rows.filter((r) => r.clientId === inv.client_id);
    const earliest = (dates: (string | null)[]) => {
      const list = dates.filter((d): d is string => d !== null).sort();
      return list[0] ?? null;
    };
    await db.execute(sql`
      INSERT INTO follow_up_state (client_id, next_follow_up, promised_date, updated_at)
      VALUES (${inv.client_id}, ${earliest(mine.map((r) => r.nextFollowUp))}, ${earliest(mine.map((r) => r.promisedDate))}, now())
      ON CONFLICT (client_id) DO UPDATE
        SET next_follow_up = EXCLUDED.next_follow_up, promised_date = EXCLUDED.promised_date, updated_at = now()`);

    await recordActivity({
      actor,
      action: "created",
      module: "followUps",
      entityId: id,
      label: `Follow-up — ${inv.client}, ${inv.number}`,
      details: `${data.method}${data.promisedDate ? `, promised ${data.promisedDate}` : ""}${data.nextFollowUp ? `, next ${data.nextFollowUp}` : ""}`,
    });
    return { ok: true };
  });
