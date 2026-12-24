/**
 * Bank Match, server side (no auth here; actions/bankMatch.ts wraps it with permissions).
 *
 * Bank Match only CHECKS the statement against invoices. Choosing an invoice or a category is
 * stored on the bank line itself; no invoice, payment or ledger figure is created or changed.
 * The one exception is Undo on a line that the earlier version recorded as a payment.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { db } from "./db";
import { clients, creditNotes, invoices, payments } from "../../../drizzle/schema";
import { stripNullsAll } from "./normalize";
import { uid } from "./id";
import { recordActivity } from "./activity";
import { buildInvoiceViews, formatMoney, round2 } from "../ledger/calc";
import type { Client, CreditNote, Invoice, Payment } from "../ledger/types";
import {
  matchStatement,
  payeeKey,
  squash,
  type BankLine,
  type Category,
  type InvoiceRef,
  type StatementInfo,
} from "../bankMatch/data";

type Actor = Parameters<typeof recordActivity>[0]["actor"];
const rows = (res: unknown) =>
  ((res as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];
const str = (v: unknown) => String(v ?? "");

export const byName = (a: NonNullable<Actor>) => a.displayName || a.username;

/** Every invoice, paid or not. */
async function loadInvoices(): Promise<InvoiceRef[]> {
  const [invRows, payRows, cnRows, clientRows] = await Promise.all([
    db.select().from(invoices).where(isNull(invoices.deletedAt)),
    db.select().from(payments).where(isNull(payments.deletedAt)),
    db.select().from(creditNotes).where(isNull(creditNotes.deletedAt)),
    db.select().from(clients).where(isNull(clients.deletedAt)),
  ]);
  const pays = stripNullsAll(payRows) as unknown as Payment[];
  const live = new Set(clientRows.map((c) => c.id));
  return buildInvoiceViews(
    stripNullsAll(invRows) as unknown as Invoice[],
    pays,
    stripNullsAll(clientRows) as unknown as Client[],
    stripNullsAll(cnRows) as unknown as CreditNote[],
  )
    .filter((v) => live.has(v.clientId))
    .map((v) => ({
      id: v.id,
      number: v.number,
      client: v.clientName,
      total: round2(v.total - v.credited),
      outstanding: round2(v.outstanding),
      payments: pays
        .filter((p) => p.invoiceId === v.id)
        .map((p) => ({ date: p.date, amount: Number(p.amount) })),
    }));
}

export interface BankData {
  lines: BankLine[];
  invoices: InvoiceRef[];
  categories: Category[];
  statements: StatementInfo[];
}

export async function loadBank(): Promise<BankData> {
  const [lineRes, catRes, stmtRes, refs] = await Promise.all([
    db.execute(
      sql`SELECT id, statement_id, date, description, amount, status, invoice_id, category_id, to_jsonb(bank_lines) -> 'invoice_ids' AS invoice_ids FROM bank_lines ORDER BY date DESC, line_no`,
    ),
    db.execute(sql`SELECT id, name FROM bank_categories ORDER BY lower(name)`),
    db.execute(sql`
      SELECT s.id, s.file_name, s.line_count, s.uploaded_by, s.uploaded_at,
             (SELECT count(*)::int FROM bank_lines l WHERE l.statement_id = s.id AND l.status = 'confirmed') AS confirmed
      FROM bank_statements s ORDER BY s.uploaded_at DESC LIMIT 30`),
    loadInvoices(),
  ]);
  const lines = matchStatement(
    rows(lineRes).map((r) => ({
      id: str(r["id"]),
      statementId: str(r["statement_id"]),
      date: str(r["date"]),
      description: str(r["description"]),
      amount: Number(r["amount"]),
      categoryId: r["category_id"] ? str(r["category_id"]) : null,
      invoiceId: r["invoice_id"] ? str(r["invoice_id"]) : null,
      // Only valid while it still starts with the line's own invoice.
      invoiceIds:
        Array.isArray(r["invoice_ids"]) && r["invoice_ids"][0] === r["invoice_id"]
          ? (r["invoice_ids"] as string[])
          : [],
      recorded: r["status"] === "confirmed",
      matched: false,
      reason: "",
    })),
    refs,
  );
  return {
    lines,
    invoices: refs,
    categories: rows(catRes).map((r) => ({ id: str(r["id"]), name: str(r["name"]) })),
    statements: rows(stmtRes).map((r) => ({
      id: str(r["id"]),
      fileName: str(r["file_name"]),
      lineCount: Number(r["line_count"]),
      uploadedBy: str(r["uploaded_by"]),
      uploadedAt: new Date(str(r["uploaded_at"])).toISOString(),
      confirmed: Number(r["confirmed"]),
    })),
  };
}

/* ------------------------------ upload ------------------------------ */

export interface UploadLine {
  lineNo: number;
  date: string;
  description: string;
  amount: number;
}

export interface UploadResult {
  statementId: string;
  added: number;
  alreadyThere: number;
}

export async function saveStatement(
  actor: NonNullable<Actor>,
  input: { fileName: string; fileHash: string; skippedOut: number; lines: UploadLine[] },
): Promise<UploadResult> {
  // The same file again adds only the lines that are missing (e.g. money out, which older
  // uploads skipped). Lines already there are left exactly as they are.
  const dup = rows(
    await db.execute(
      sql`SELECT id FROM bank_statements WHERE file_hash = ${input.fileHash} LIMIT 1`,
    ),
  )[0];
  const statementId = dup ? str(dup["id"]) : uid("bs");
  if (!dup)
    await db.execute(sql`
      INSERT INTO bank_statements (id, file_name, file_hash, line_count, skipped_out, uploaded_by)
      VALUES (${statementId}, ${input.fileName}, ${input.fileHash}, 0, 0, ${byName(actor)})`);
  try {
    // Same date + amount + text inside one file are different payments: the n-th one gets key ":n".
    // The same line in an overlapping statement gets the same key and is skipped.
    const seen = new Map<string, number>();
    const prepared = input.lines.map((l) => {
      const base = createHash("sha256")
        .update(`${l.date}|${l.amount.toFixed(2)}|${squash(l.description)}`)
        .digest("hex")
        .slice(0, 32);
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      return { ...l, id: uid("bl"), key: `${base}:${n}` };
    });
    const rules = await loadRules();
    let added = 0;
    for (let i = 0; i < prepared.length; i += 400) {
      const chunk = prepared.slice(i, i + 400);
      const values = chunk.map(
        (l) =>
          sql`(${l.id}, ${statementId}, ${l.lineNo}, ${l.date}, ${l.description}, ${l.amount}, ${l.key}, ${rules.get(payeeKey(l.description, l.amount)) ?? null})`,
      );
      const ins = rows(
        await db.execute(sql`
          INSERT INTO bank_lines (id, statement_id, line_no, date, description, amount, dedupe_key, category_id)
          VALUES ${sql.join(values, sql`, `)} ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`),
      );
      added += ins.length;
    }
    await db.execute(
      sql`UPDATE bank_statements SET skipped_out = 0, line_count = (SELECT count(*) FROM bank_lines WHERE statement_id = ${statementId}) WHERE id = ${statementId}`,
    );
    await recordActivity({
      actor,
      action: "created",
      module: "payments",
      entityId: statementId,
      label: `Bank statement ${input.fileName}`,
      details: `${added} new lines${input.lines.length - added > 0 ? `, ${input.lines.length - added} already uploaded before` : ""}`,
    });
    return { statementId, added, alreadyThere: input.lines.length - added };
  } catch (err) {
    if (!dup)
      await db
        .execute(sql`DELETE FROM bank_statements WHERE id = ${statementId}`)
        .catch(() => undefined);
    console.error("saveStatement failed", err);
    throw new Error("The statement could not be saved.");
  }
}

export async function removeStatement(actor: NonNullable<Actor>, id: string): Promise<void> {
  const [s] = rows(await db.execute(sql`SELECT file_name FROM bank_statements WHERE id = ${id}`));
  if (!s) throw new Error("This statement no longer exists.");
  const [c] = rows(
    await db.execute(
      sql`SELECT count(*)::int AS n FROM bank_lines WHERE statement_id = ${id} AND status = 'confirmed'`,
    ),
  );
  if (Number(c?.["n"]) > 0) {
    throw new Error(
      "Some payments from this statement are already recorded. Undo them first, then delete the statement.",
    );
  }
  await db.execute(sql`DELETE FROM bank_statements WHERE id = ${id}`);
  await recordActivity({
    actor,
    action: "deleted",
    module: "payments",
    entityId: id,
    label: `Bank statement ${str(s["file_name"])}`,
  });
}

/* ------------------------------ choices and categories ------------------------------ */

/** Remembers the invoice(s) a person picked for a line (empty clears it). Only the line changes. */
export async function setLineInvoices(lineId: string, invoiceIds: string[]): Promise<void> {
  const ids = [...new Set(invoiceIds)];
  const hasList =
    rows(
      await db.execute(
        sql`SELECT 1 FROM information_schema.columns WHERE table_name = 'bank_lines' AND column_name = 'invoice_ids'`,
      ),
    ).length > 0;
  if (!hasList && ids.length > 1)
    throw new Error("Run schema/bank-match-multi-invoice-migration.sql on the database first.");
  const list = hasList
    ? sql`, invoice_ids = ${JSON.stringify(ids.length > 1 ? ids : [])}::jsonb`
    : sql``;
  const r = rows(
    await db.execute(
      sql`UPDATE bank_lines SET invoice_id = ${ids[0] ?? null}${list} WHERE id = ${lineId} AND status <> 'confirmed' RETURNING id`,
    ),
  );
  if (r.length === 0) throw new Error("This line cannot be changed.");
}

async function loadRules(): Promise<Map<string, string>> {
  const res = rows(await db.execute(sql`SELECT payee_key, category_id FROM bank_category_rules`));
  return new Map(res.map((r) => [str(r["payee_key"]), str(r["category_id"])]));
}

const inList = (ids: string[]) =>
  sql.join(
    ids.map((i) => sql`${i}`),
    sql`, `,
  );

/**
 * Sets the category on the chosen lines and remembers it for their payees: other lines of the
 * same payee that have no category yet get it now, and later uploads get it automatically.
 * null clears the chosen lines and forgets those payees.
 */
export async function setLinesCategory(ids: string[], categoryId: string | null): Promise<void> {
  const all = rows(
    await db.execute(sql`SELECT id, description, amount, category_id FROM bank_lines`),
  ).map((r) => ({
    id: str(r["id"]),
    key: payeeKey(str(r["description"]), Number(r["amount"])),
    empty: !r["category_id"],
  }));
  const chosen = new Set(ids);
  const keys = [...new Set(all.filter((l) => chosen.has(l.id) && l.key).map((l) => l.key))];
  const targets = [...ids];
  if (categoryId) {
    const same = new Set(keys);
    for (const l of all) if (l.empty && same.has(l.key) && !chosen.has(l.id)) targets.push(l.id);
  }
  await db.execute(
    sql`UPDATE bank_lines SET category_id = ${categoryId} WHERE id IN (${inList(targets)})`,
  );
  if (keys.length === 0) return;
  if (!categoryId) {
    await db.execute(sql`DELETE FROM bank_category_rules WHERE payee_key IN (${inList(keys)})`);
    return;
  }
  await db.execute(sql`
    INSERT INTO bank_category_rules (payee_key, category_id)
    VALUES ${sql.join(
      keys.map((k) => sql`(${k}, ${categoryId})`),
      sql`, `,
    )}
    ON CONFLICT (payee_key) DO UPDATE SET category_id = EXCLUDED.category_id`);
}

export async function renameCategory(id: string, name: string): Promise<void> {
  const [same] = rows(
    await db.execute(
      sql`SELECT id FROM bank_categories WHERE lower(name) = lower(${name}) AND id <> ${id}`,
    ),
  );
  if (same) throw new Error("A category with this name already exists.");
  await db.execute(sql`UPDATE bank_categories SET name = ${name} WHERE id = ${id}`);
}

export async function addCategory(name: string): Promise<string> {
  const [same] = rows(
    await db.execute(sql`SELECT id FROM bank_categories WHERE lower(name) = lower(${name})`),
  );
  if (same) return str(same["id"]);
  const id = uid("bc");
  await db.execute(sql`INSERT INTO bank_categories (id, name) VALUES (${id}, ${name})`);
  return id;
}

/** Its lines become uncategorised (the database clears them). */
export async function removeCategory(id: string): Promise<void> {
  await db.execute(sql`DELETE FROM bank_categories WHERE id = ${id}`);
}

/* ------------------------------ undo (earlier recordings) ------------------------------ */

/** Removes the payment that the earlier version of Bank Match recorded for this line. */
export async function undoRecorded(actor: NonNullable<Actor>, lineId: string): Promise<void> {
  const [l] = rows(
    await db.execute(sql`SELECT payment_id, amount FROM bank_lines WHERE id = ${lineId}`),
  );
  const claim = rows(
    await db.execute(
      sql`UPDATE bank_lines SET status = 'open', decided_by = '', decided_at = NULL WHERE id = ${lineId} AND status = 'confirmed' RETURNING id`,
    ),
  );
  if (!l || claim.length === 0) throw new Error("This line was already changed.");
  const pid = l["payment_id"] ? str(l["payment_id"]) : null;
  if (pid) {
    await db
      .update(payments)
      .set({ deletedAt: new Date() })
      .where(and(eq(payments.id, pid), isNull(payments.deletedAt)));
    await recordActivity({
      actor,
      action: "deleted",
      module: "payments",
      entityId: pid,
      label: `Payment of ${formatMoney(Number(l["amount"]))}`,
      details: "Undone from Bank Match",
    });
  }
  await db.execute(
    sql`UPDATE bank_lines SET invoice_id = NULL, payment_id = NULL WHERE id = ${lineId}`,
  );
}
