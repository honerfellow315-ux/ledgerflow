/**
 * Bank Match server functions.
 *  - Seeing the screen needs Payments (view) and Invoices (view), because it shows invoice amounts.
 *  - Uploading, choosing invoices and categorising need Payments (create).
 *  - Deleting an upload or a category, and undoing an old recorded payment, need Payments (delete).
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requirePermission } from "../server/auth";
import { isRealDay } from "../tasks/rules";
import {
  addCategory,
  loadBank,
  removeCategory,
  removeStatement,
  renameCategory,
  saveStatement,
  setLineInvoices,
  setLinesCategory,
  undoRecorded,
  type BankData,
  type UploadResult,
} from "../server/bankMatch";
import { MAX_BANK_LINES } from "../bankMatch/parse";

async function may(action: "view" | "create" | "delete") {
  await requirePermission("invoices", "view");
  return requirePermission("payments", action);
}

const id = z.string().min(1).max(100);

export const listBank = createServerFn({ method: "GET" }).handler(async (): Promise<BankData> => {
  await may("view");
  return loadBank();
});

export const uploadStatement = createServerFn({ method: "POST" })
  .validator(
    z.object({
      fileName: z.string().trim().min(1).max(200),
      fileHash: z.string().regex(/^[0-9a-f]{64}$/, "The file could not be checked."),
      skippedOut: z.number().int().min(0).max(1_000_000),
      lines: z
        .array(
          z.object({
            lineNo: z.number().int().min(1).max(1_000_000),
            date: z.string().refine(isRealDay, "That is not a real date."),
            description: z.string().trim().min(1).max(300),
            amount: z.number().min(-10_000_000).max(10_000_000),
          }),
        )
        .min(1, "There are no transactions in this file.")
        .max(MAX_BANK_LINES),
    }),
  )
  .handler(async ({ data }): Promise<UploadResult> => saveStatement(await may("create"), data));

export const chooseInvoice = createServerFn({ method: "POST" })
  .validator(z.object({ lineId: id, invoiceIds: z.array(id).max(50) }))
  .handler(async ({ data }) => {
    await may("create");
    await setLineInvoices(data.lineId, data.invoiceIds);
    return { ok: true };
  });

export const categorise = createServerFn({ method: "POST" })
  .validator(z.object({ lineIds: z.array(id).min(1).max(1000), categoryId: id.nullable() }))
  .handler(async ({ data }) => {
    await may("create");
    await setLinesCategory(data.lineIds, data.categoryId);
    return { ok: true };
  });

export const createCategory = createServerFn({ method: "POST" })
  .validator(z.object({ name: z.string().trim().min(1).max(40) }))
  .handler(async ({ data }) => {
    await may("create");
    return { id: await addCategory(data.name) };
  });

export const deleteCategory = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }) => {
    await may("delete");
    await removeCategory(data.id);
    return { ok: true };
  });

export const undoBankLine = createServerFn({ method: "POST" })
  .validator(z.object({ lineId: id }))
  .handler(async ({ data }) => {
    await undoRecorded(await may("delete"), data.lineId);
    return { ok: true };
  });

export const deleteBankStatement = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .handler(async ({ data }) => {
    await removeStatement(await may("delete"), data.id);
    return { ok: true };
  });

export const editCategory = createServerFn({ method: "POST" })
  .validator(z.object({ id, name: z.string().trim().min(1).max(40) }))
  .handler(async ({ data }) => {
    await may("create");
    await renameCategory(data.id, data.name);
    return { ok: true };
  });
