/**
 * LedgerFlow database schema (Postgres, via Drizzle ORM).
 *
 * Target: Neon (https://neon.tech) — free serverless Postgres, no card required.
 * Works unchanged on any other Postgres host (Railway, Fly.io, a local Postgres, etc).
 */
import { sql } from "drizzle-orm";
import {
  pgTable,
  pgEnum,
  text,
  integer,
  numeric,
  boolean,
  timestamp,
  varchar,
  jsonb,
  index,
  uniqueIndex,
  primaryKey,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { Permissions } from "../src/lib/permissions";

const money = (name: string) => numeric(name, { precision: 12, scale: 2, mode: "number" });

// Real Postgres enums (not just varchar) so the DB rejects bad values too,
// and so Drizzle infers the same union types the frontend already uses
// (src/lib/ledger/types.ts) instead of plain `string`.
export const clientStatusEnum = pgEnum("client_status", ["active", "on-hold", "closed"]);
// NOTE: payment methods used to be this fixed Postgres enum. They're now
// free-form/reusable (Settings > Payment Methods lets you add custom ones),
// so the `method` columns below use plain `text` instead — see the
// migration at the bottom of schema/ledgerflow-schema.sql. The enum type
// itself is left in place in the database (unused) rather than dropped.
export const creditNoteStatusEnum = pgEnum("credit_note_status", ["draft", "issued", "applied"]);

/* ---------- Auth ---------- */

// Multi-user RBAC. `role: "admin"` always passes every permission check
// (see requirePermission() in src/lib/server/auth.ts) regardless of what's
// in `permissions` — admins don't need every box ticked by hand.
// `permissions` is a sparse Record<module, Record<action, boolean>>; a
// missing module/action key is treated as `false` (see hasPermission()).
export const userRoleEnum = pgEnum("user_role", ["admin", "user"]);

// NOTE: this table used to be `admin_users` (single shared login, no roles).
// It's renamed to `users` here — see README-BACKEND.md's "Migrating from
// admin_users" section for how existing installs move their one row across
// without locking themselves out.
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  username: varchar("username", { length: 64 }).notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  displayName: text("display_name").notNull().default(""),
  role: userRoleEnum("role").notNull().default("user"),
  // Record<module, Record<action, boolean>> — see src/lib/permissions.ts for
  // the canonical module/action lists. Ignored entirely for admins.
  permissions: jsonb("permissions")
    .$type<Permissions>()
    .notNull()
    .default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Who created this account, for audit purposes. Null for the original
  // bootstrap admin (created via scripts/create-admin.ts, not through the
  // app). Self-referencing, so it must stay nullable.
  createdBy: text("created_by").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  // Which companies this user may see: "all" or "selected" (ids live in
  // user_company_access). Billing = `companies`, payroll = `payroll_companies`.
  // Ignored for admins. Users created after the migration start on "selected"
  // with no companies; see schema/company-access-migration.sql.
  billingAccess: text("billing_access").$type<"all" | "selected">().notNull().default("selected"),
  payrollAccess: text("payroll_access").$type<"all" | "selected">().notNull().default("selected"),
});

// Allowed company ids for users on "selected" access. `kind` says which table
// `companyId` points to (companies or payroll_companies), so there is no foreign key.
export const userCompanyAccess = pgTable(
  "user_company_access",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"billing" | "payroll">().notNull(),
    companyId: text("company_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.kind, t.companyId] }),
    index("user_company_access_company_idx").on(t.kind, t.companyId),
  ],
);
export type UserCompanyAccessRow = typeof userCompanyAccess.$inferSelect;

// Proper user activity log: who created/edited/deleted/restored what, and
// when. Every server fn that mutates data (see src/lib/server/activity.ts
// and its call sites across src/lib/actions/*.ts) writes one row here after
// it succeeds. `userId` is nullable and `username`/`displayName` are
// snapshotted onto the row itself (not just joined via userId) so the log
// stays readable — with the name of who did it — even after that user
// account is later deleted. Admin-only screen: src/routes/activity-log.index.tsx.
export const activityLog = pgTable("activity_log", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
  username: text("username").notNull().default("system"),
  displayName: text("display_name").notNull().default(""),
  // "created" | "updated" | "deleted" | "restored" | "purged" | "login" |
  // "login_failed" | "logout" — see ActivityAction in src/lib/server/activity.ts.
  action: text("action").notNull(),
  // Which part of the app this happened in — "clients", "invoices", "users",
  // "settings", "auth", etc. Loosely mirrors Module from permissions.ts but
  // also covers non-module surfaces like "auth" and "users".
  module: text("module").notNull(),
  entityId: text("entity_id"),
  // Human-readable line identifying what was affected, e.g.
  // "Invoice INV-045 — Acme Ltd", snapshotted at the time of the action so
  // it still reads sensibly even if the record is later changed or deleted.
  label: text("label").notNull().default(""),
  // Optional extra context, e.g. which fields changed on an update.
  details: text("details"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(), // SHA-256 hash of the random cookie token (the raw token is never stored)
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ---------- Core ledger tables (mirrors src/lib/ledger/types.ts) ---------- */

// A billing entity ("we run 4-5 companies through this system"). A client is
// optionally linked to one via `clients.companyId`; when linked, invoices and
// statements for that client show this company's details instead of the
// single global Settings business profile.
export const companies = pgTable("companies", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().default(""),
  phone: text("phone").notNull().default(""),
  address: text("address").notNull().default(""),
  vatNumber: text("vat_number").notNull().default(""),
  companyNumber: text("company_number").notNull().default(""),
  website: text("website").notNull().default(""),
  bankDetails: text("bank_details").notNull().default(""),
  logo: text("logo").notNull().default(""),
  // Pre-printed letterhead the invoice/statement is rendered on top of, as a
  // data URL (full A4 page image). When set, this replaces the plain
  // logo+name header on invoices for this company.
  letterhead: text("letterhead").notNull().default(""),
  // How far down/up (in mm, from the A4 page edge) the printable content
  // must stay clear of the letterhead's own header/footer artwork. Filled in
  // automatically from a scan of the uploaded image, editable by the user.
  letterheadMarginTop: numeric("letterhead_margin_top", { precision: 6, scale: 2, mode: "number" })
    .notNull()
    .default(0),
  letterheadMarginBottom: numeric("letterhead_margin_bottom", {
    precision: 6,
    scale: 2,
    mode: "number",
  })
    .notNull()
    .default(0),
  // Company-specific default invoice-number prefix (e.g. "FFM-"). Empty
  // string = fall back to the global Settings invoicePrefix.
  invoicePrefix: text("invoice_prefix").notNull().default(""),
  // Recycle bin: set instead of actually removing the row when a user
  // deletes it. Null = active/visible everywhere as normal. Every
  // list*() server fn filters this out; deleteX() sets it instead of
  // running a real DELETE; restoreX() clears it back to null. Only an
  // admin, via the Recycle Bin screen (src/lib/actions/trash.ts), can see
  // or permanently purge soft-deleted rows.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const clients = pgTable("clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  company: text("company").notNull().default(""),
  email: text("email").notNull().default(""),
  phone: text("phone").notNull().default(""),
  address: text("address").notNull().default(""),
  status: clientStatusEnum("status").notNull().default("active"),
  rate: money("rate"),
  paymentTermDays: integer("payment_term_days"),
  vatNumber: text("vat_number"),
  accountReference: text("account_reference"),
  startDate: text("start_date"), // yyyy-mm-dd
  notes: text("notes"),
  // Which of our own billing companies this client is invoiced under.
  // Null = fall back to the global Settings business profile.
  companyId: text("company_id").references(() => companies.id, { onDelete: "set null" }),
  // See companies.deletedAt above — same recycle-bin pattern.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const invoices = pgTable(
  "invoices",
  {
    id: text("id").primaryKey(),
    number: text("number").notNull(),
    billingScope: text("billing_scope"),
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    month: text("month"), // yyyy-mm
    invoiceDate: text("invoice_date").notNull(), // yyyy-mm-dd
    dueDate: text("due_date").notNull(), // yyyy-mm-dd
    poReference: text("po_reference"),
    // Optional "who this was really billed for" — used when one client record
    // (e.g. a management/agency account) carries invoices for several end
    // clients. Plain nullable text: existing rows stay NULL (= unassigned) and
    // are never modified.
    endClient: text("end_client"),
    description: text("description").notNull().default(""),
    // Optional second description line (printed under the main description).
    description2: text("description_2"),
    amountExVat: money("amount_ex_vat").notNull(),
    // Only set when the invoice was billed as Hours × Rate instead of a fixed
    // amount. `amountExVat` above always holds the final total either way.
    hours: numeric("hours", { precision: 10, scale: 2, mode: "number" }),
    rate: money("rate"),
    // Payroll split: of `hours`, this many were paid through payroll at
    // `payrollRate` (no VAT). The remaining hours use `rate`. NULL = no split.
    payrollHours: numeric("payroll_hours", { precision: 10, scale: 2, mode: "number" }),
    payrollRate: money("payroll_rate"),
    vatIncluded: boolean("vat_included").notNull().default(false),
    vatRate: numeric("vat_rate", { precision: 5, scale: 2, mode: "number" }).notNull().default(20),
    paymentTerms: text("payment_terms").notNull().default(""),
    notes: text("notes"),
    // Follow-up stage chosen on the Invoices list; NULL = none. See PROCESS_STATUS_LABEL.
    processStatus: text("process_status"),
    // Approval status — deliberately separate from payment status (see below).
    approved: boolean("approved").notNull().default(false),
    // 'full' (default) applies VAT to the whole amountExVat, unchanged from
    // prior behaviour. 'remaining' applies VAT only to the currently
    // outstanding ex-VAT balance, never retroactively to amounts already paid.
    vatMode: text("vat_mode").notNull().default("full"),
    // Only used when vatMode = 'remaining': the ex-VAT amount that had already
    // been paid (e.g. a payroll payment) at the moment VAT was applied. VAT is
    // charged on (amountExVat - vatPaidBefore) and that base is FROZEN — payments
    // recorded afterwards never shrink it. Null = legacy row (falls back to the
    // old "paid so far" behaviour).
    vatPaidBefore: money("vat_paid_before"),
    // Set when this invoice is an "Additional Invoice" against an original —
    // a separate, independently-tracked invoice that references but never
    // modifies the original. Several additional invoices may share one.
    originalInvoiceId: text("original_invoice_id").references((): AnyPgColumn => invoices.id, {
      onDelete: "set null",
    }),
    // See companies.deletedAt above — same recycle-bin pattern.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("invoices_scope_number_uq").on(t.billingScope, sql`lower(btrim(${t.number}))`),
  ],
);

export const invoiceLineItems = pgTable("invoice_line_items", {
  id: text("id").primaryKey(),
  invoiceId: text("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "cascade" }),
  description: text("description").notNull().default(""),
  quantity: numeric("quantity", { precision: 10, scale: 2, mode: "number" }).notNull().default(1),
  unitPrice: money("unit_price").notNull().default(0),
  amountExVat: money("amount_ex_vat").notNull().default(0),
  // Preserves row order in the UI/PDF; not relied on for calculations.
  orderIndex: integer("order_index").notNull().default(0),
  // When true, this line's quantity is a number of HOURS. Ticked lines add up to the invoice's
  // total hours (shown in the Invoices list); the money maths is unchanged (quantity x price).
  isHours: boolean("is_hours").notNull().default(false),
});

export const payments = pgTable("payments", {
  id: text("id").primaryKey(),
  invoiceId: text("invoice_id")
    .notNull()
    .references(() => invoices.id, { onDelete: "cascade" }),
  clientId: text("client_id")
    .notNull()
    .references(() => clients.id, { onDelete: "cascade" }),
  date: text("date").notNull(), // yyyy-mm-dd
  // Free-form/reusable — see note above paymentMethodEnum's old declaration.
  method: text("method").notNull().default("Bank Transfer"),
  amount: money("amount").notNull(),
  reference: text("reference").notNull().default(""),
  notes: text("notes"),
  // Hours-wise payment recording: when a payment is entered as "N hours at
  // this entry's rate" rather than a typed amount, these two capture that
  // so the Hours screen can show how many hours have been paid vs remain
  // (see hoursPaidForEntry() in calc.ts). Both null for an ordinary
  // fixed-amount payment — the invoice link above is unaffected either way.
  hoursEntryId: text("hours_entry_id").references((): AnyPgColumn => hoursEntries.id, {
    onDelete: "set null",
  }),
  hoursPaid: numeric("hours_paid", { precision: 10, scale: 2, mode: "number" }),
  // See companies.deletedAt above — same recycle-bin pattern.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const expenses = pgTable("expenses", {
  id: text("id").primaryKey(),
  date: text("date").notNull(),
  category: text("category").notNull().default(""),
  description: text("description").notNull().default(""),
  amountExVat: money("amount_ex_vat").notNull(),
  vatAmount: money("vat_amount").notNull().default(0),
  method: text("method").notNull().default("Bank Transfer"),
  paidTo: text("paid_to").notNull().default(""),
  reference: text("reference"),
  comments: text("comments"),
  // Optional job-costing link: ties this expense to the invoice it was
  // incurred for (e.g. a device repair invoice), so the invoice list can
  // net "invoiced minus this expense" without forcing every expense to
  // have one — most day-to-day expenses have no linked invoice at all.
  invoiceId: text("invoice_id").references((): AnyPgColumn => invoices.id, {
    onDelete: "set null",
  }),
  // See companies.deletedAt above — same recycle-bin pattern.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const hoursEntries = pgTable("hours_entries", {
  id: text("id").primaryKey(),
  month: text("month").notNull(), // yyyy-mm
  clientId: text("client_id")
    .notNull()
    .references(() => clients.id, { onDelete: "cascade" }),
  totalHours: numeric("total_hours", { precision: 10, scale: 2, mode: "number" })
    .notNull()
    .default(0),
  payrollHours: numeric("payroll_hours", { precision: 10, scale: 2, mode: "number" })
    .notNull()
    .default(0),
  managementPayrollHours: numeric("management_payroll_hours", {
    precision: 10,
    scale: 2,
    mode: "number",
  })
    .notNull()
    .default(0),
  unpaidHours: numeric("unpaid_hours", { precision: 10, scale: 2, mode: "number" })
    .notNull()
    .default(0),
  rate: money("rate").notNull().default(0),
  // Rate the payroll hours were paid at (e.g. 12.45). NULL = not set.
  payrollRate: money("payroll_rate"),
  notes: text("notes"),
  // The invoice raised for this month's hours, if any — same pattern as
  // subcontractEntries.invoiceId below. Lets the Hours screen show that an
  // entry has already been billed.
  invoiceId: text("invoice_id").references((): AnyPgColumn => invoices.id, {
    onDelete: "set null",
  }),
  // See companies.deletedAt above — same recycle-bin pattern.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const subcontractEntries = pgTable("subcontract_entries", {
  id: text("id").primaryKey(),
  month: text("month").notNull(),
  // An entry belongs to a client OR directly to one of our billing companies: exactly one of
  // clientId / companyId is set. Company entries have no related invoice.
  clientId: text("client_id").references(() => clients.id, { onDelete: "cascade" }),
  companyId: text("company_id").references(() => companies.id, { onDelete: "cascade" }),
  // The client invoice / work allocation this subcontracted work belongs to.
  invoiceId: text("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
  // Who the hours were subcontracted out to — separate from the client the
  // work was billed to (clientId above).
  subcontractorName: text("subcontractor_name").notNull().default(""),
  hoursProceed: numeric("hours_proceed", { precision: 10, scale: 2, mode: "number" })
    .notNull()
    .default(0),
  rate: money("rate").notNull().default(0),
  description: text("description"),
  reference: text("reference"),
  invoiceDate: text("invoice_date"),
  dueDate: text("due_date"),
  invoiceNumber: text("invoice_number"),
  notes: text("notes"),
  // Off by default — most subcontractor payments are zero-rated/exempt.
  vatIncluded: boolean("vat_included").notNull().default(false),
  vatRate: numeric("vat_rate", { precision: 5, scale: 2, mode: "number" }).notNull().default(0),
  // See companies.deletedAt above — same recycle-bin pattern.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const creditNotes = pgTable("credit_notes", {
  id: text("id").primaryKey(),
  number: text("number").notNull(),
  clientId: text("client_id")
    .notNull()
    .references(() => clients.id, { onDelete: "cascade" }),
  invoiceId: text("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
  date: text("date").notNull(),
  reason: text("reason").notNull().default(""),
  description: text("description"),
  // Optional second description, printed under the main one (same as invoices).
  description2: text("description_2"),
  amountExVat: money("amount_ex_vat").notNull(),
  // Set when the credit was entered as Hours x Rate; NULL for a fixed amount or line items.
  hours: numeric("hours", { precision: 10, scale: 2, mode: "number" }),
  rate: money("rate"),
  vatIncluded: boolean("vat_included").notNull().default(false),
  vatRate: numeric("vat_rate", { precision: 5, scale: 2, mode: "number" }).notNull().default(20),
  status: creditNoteStatusEnum("status").notNull().default("draft"),
  // Approval status: internal sign-off, separate from the draft / issued / applied status.
  approved: boolean("approved").notNull().default(false),
  comments: text("comments"),
  // See companies.deletedAt above — same recycle-bin pattern.
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

export const creditNoteLineItems = pgTable("credit_note_line_items", {
  id: text("id").primaryKey(),
  creditNoteId: text("credit_note_id")
    .notNull()
    .references(() => creditNotes.id, { onDelete: "cascade" }),
  description: text("description").notNull().default(""),
  quantity: numeric("quantity", { precision: 10, scale: 2, mode: "number" }).notNull().default(1),
  unitPrice: money("unit_price").notNull().default(0),
  amountExVat: money("amount_ex_vat").notNull().default(0),
  orderIndex: integer("order_index").notNull().default(0),
  // When true, this line's quantity is a number of HOURS (same as invoice line items).
  isHours: boolean("is_hours").notNull().default(false),
});

// Single-row table: one settings record per installation (id is always "default").
export const settings = pgTable("settings", {
  id: text("id").primaryKey().default("default"),
  businessName: text("business_name").notNull().default(""),
  businessEmail: text("business_email").notNull().default(""),
  businessPhone: text("business_phone").notNull().default(""),
  businessAddress: text("business_address").notNull().default(""),
  vatNumber: text("vat_number").notNull().default(""),
  companyNumber: text("company_number").notNull().default(""),
  businessWebsite: text("business_website").notNull().default(""),
  defaultVatRate: numeric("default_vat_rate", { precision: 5, scale: 2, mode: "number" })
    .notNull()
    .default(20),
  currency: text("currency").notNull().default("GBP"),
  paymentMethods: text("payment_methods")
    .array()
    .notNull()
    .default(["Bank Transfer", "Cash", "Payroll", "Other"]),
  paymentTerms: text("payment_terms").array().notNull().default(["On receipt", "30 days"]),
  expenseCategories: text("expense_categories").array().notNull().default(["Other"]),
  invoicePrefix: text("invoice_prefix").notNull().default("INV-"),
  nextInvoiceNumber: integer("next_invoice_number").notNull().default(1),
  creditNotePrefix: text("credit_note_prefix").notNull().default("CN-"),
  bankDetails: text("bank_details").notNull().default(""),
  businessLogo: text("business_logo").notNull().default(""),
  // Default letterhead used for clients not billed under a specific company
  // (see `companies.letterhead` above for the per-company version).
  businessLetterhead: text("business_letterhead").notNull().default(""),
  letterheadMarginTop: numeric("letterhead_margin_top", { precision: 6, scale: 2, mode: "number" })
    .notNull()
    .default(0),
  letterheadMarginBottom: numeric("letterhead_margin_bottom", {
    precision: 6,
    scale: 2,
    mode: "number",
  })
    .notNull()
    .default(0),
});

/* ---------- Salary sheet (staff, periods, shifts, payroll, cash payments) ---------- */

// One row per staff member — ever. Repeats nothing month to month; every
// month's salary line points back here. NI / bank details live here only and
// are protected by the separate "staff" permission module.
export const payrollStaff = pgTable("payroll_staff", {
  id: text("id").primaryKey(),
  rssId: text("rss_id").notNull().default(""),
  essId: text("ess_id").notNull().default(""),
  // The person's ID inside every other shift company: { "ABC": "1234" }.
  // RSS / ESS keep their own columns above.
  extIds: jsonb("ext_ids").$type<Record<string, string>>().notNull().default({}),
  ni: text("ni").notNull().default(""),
  name: text("name").notNull(),
  tag: text("tag").notNull().default(""),
  // "Name 12345678 04-29-09" — free text for now, same as the Excel column.
  accountDetail: text("account_detail").notNull().default(""),
  area: text("area").notNull().default(""),
  notes: text("notes"),
  active: boolean("active").notNull().default(true),
  // --- "All Payroll Format" fields (all nullable; dates are yyyy-mm-dd text; age is never stored) ---
  dob: text("dob"),
  gender: text("gender"),
  rtwShareCode: text("rtw_share_code"),
  shareCodeExpiry: text("share_code_expiry"),
  address: text("address"),
  town: text("town"),
  postCode: text("post_code"),
  uniform: text("uniform"),
  accountHolderName: text("account_holder_name"),
  accountNumber: text("account_number"),
  sortCode: text("sort_code"),
  employmentStartDate: text("employment_start_date"),
  employmentEndDate: text("employment_end_date"),
  contractStatus: text("contract_status"), // Active | P45 | Need P45
  email: text("email"),
  immigrationStatus: text("immigration_status"),
  hoursAllowed: text("hours_allowed"),
  siaNumber: text("sia_number"),
  role: text("role"),
  serviceType: text("service_type"),
});

// The companies that supply raw shift exports. RSS and ESS are seeded; the
// client can add as many more as needed from the UI (no code change).
export const shiftCompanies = pgTable("shift_companies", {
  code: text("code").primaryKey(), // upper-case, e.g. "RSS"
  name: text("name").notNull(),
  active: boolean("active").notNull().default(true),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// The payroll columns of the sheet (ESS, Fortexo, Secure FM, SES, SPL,
// HS Guarding, Leverage, ...). Managed from the UI so a new company never
// needs a code change.
export const payrollCompanies = pgTable("payroll_companies", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  orderIndex: integer("order_index").notNull().default(0),
  active: boolean("active").notNull().default(true),
  // Payroll sheet (All Payroll Format): default hourly rate + print details.
  defaultRate: numeric("default_rate", { precision: 10, scale: 2, mode: "number" })
    .notNull()
    .default(0),
  address: text("address"),
  notes: text("notes"),
});

// Which staff belong to which payroll company. One person can be in several
// companies (same staff record, same ID). rate NULL = the company's default rate.
export const payrollCompanyStaff = pgTable(
  "payroll_company_staff",
  {
    id: text("id").primaryKey(),
    companyId: text("company_id")
      .notNull()
      .references(() => payrollCompanies.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => payrollStaff.id, { onDelete: "cascade" }),
    active: boolean("active").notNull().default(true),
    rate: numeric("rate", { precision: 10, scale: 2, mode: "number" }),
    startDate: text("start_date"),
    endDate: text("end_date"),
    // Active | Need P45 | P45 for THIS company only. NULL = use the staff record's own status.
    contractStatus: text("contract_status"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("payroll_company_staff_uq").on(t.companyId, t.staffId),
    index("payroll_company_staff_staff_idx").on(t.staffId),
  ],
);

// One payroll sheet = one payroll company x one month. draft -> reviewed -> verified -> closed.
export const payrollSheets = pgTable(
  "payroll_sheets",
  {
    id: text("id").primaryKey(),
    companyId: text("company_id")
      .notNull()
      .references(() => payrollCompanies.id, { onDelete: "cascade" }),
    month: text("month").notNull(), // yyyy-mm
    status: text("status").notNull().default("draft"),
    notes: text("notes"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("payroll_sheets_company_month_uq").on(t.companyId, t.month)],
);

// One line = one staff member on one sheet. Total hours and amount are computed, never stored.
export const payrollLines = pgTable(
  "payroll_lines",
  {
    id: text("id").primaryKey(),
    sheetId: text("sheet_id")
      .notNull()
      .references(() => payrollSheets.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => payrollStaff.id, { onDelete: "cascade" }),
    unitsHours: numeric("units_hours", { precision: 10, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    bankHolidayHours: numeric("bank_holiday_hours", { precision: 10, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    holidayEntitlement: numeric("holiday_entitlement", {
      precision: 10,
      scale: 2,
      mode: "number",
    })
      .notNull()
      .default(0),
    comment: text("comment").notNull().default(""),
    rate: numeric("rate", { precision: 10, scale: 2, mode: "number" }).notNull().default(0),
    // NULL = Amount is Rate x Total Hours. Set = fixed monthly pay (guards not paid by hours).
    uniformCost: numeric("uniform_cost", { precision: 10, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    fixedAmount: numeric("fixed_amount", { precision: 10, scale: 2, mode: "number" }),
    // NULL = holiday entitlement is information only. Set = those hours are paid at this rate.
    holidayRate: numeric("holiday_rate", { precision: 10, scale: 2, mode: "number" }),
    // DWP site: hours worked at the DWP site and the (different) rate paid for them.
    // units_hours / rate are the "Other site" hours and rate.
    dwpHours: numeric("dwp_hours", { precision: 10, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    dwpRate: numeric("dwp_rate", { precision: 10, scale: 2, mode: "number" }).notNull().default(0),
    // The staff member who referred this person (optional, information only).
    referredByStaffId: text("referred_by_staff_id").references(() => payrollStaff.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    uniqueIndex("payroll_lines_sheet_staff_uq").on(t.sheetId, t.staffId),
    index("payroll_lines_staff_idx").on(t.staffId),
  ],
);

// One month = one run. draft -> reviewed -> verified -> closed (locked).
export const salaryPeriods = pgTable("salary_periods", {
  id: text("id").primaryKey(),
  month: text("month").notNull().unique(), // yyyy-mm
  status: text("status").notNull().default("draft"),
  notes: text("notes"),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// One line of the sheet: one staff member in one month.
export const salaryEntries = pgTable(
  "salary_entries",
  {
    id: text("id").primaryKey(),
    periodId: text("period_id")
      .notNull()
      .references(() => salaryPeriods.id, { onDelete: "cascade" }),
    staffId: text("staff_id")
      .notNull()
      .references(() => payrollStaff.id, { onDelete: "cascade" }),
    rssAmount: money("rss_amount").notNull().default(0),
    rssHours: numeric("rss_hours", { precision: 10, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    essAmount: money("ess_amount").notNull().default(0),
    essHours: numeric("ess_hours", { precision: 10, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    // Earnings from every other shift company: { "ABC": { amount, hours } }.
    // Derived from salary_shifts on each import, like the RSS / ESS columns.
    extra: jsonb("extra")
      .$type<Record<string, { amount: number; hours: number }>>()
      .notNull()
      .default({}),
    // -OverPaid / +Remaining from the previous month (replaces the Excel
    // "OverPaid last month" lookup sheet).
    carryForward: money("carry_forward").notNull().default(0),
    taxDeduction: money("tax_deduction").notNull().default(0),
    deduction: money("deduction").notNull().default(0),
    deductionNote: text("deduction_note"),
    // Expenses of this person for the month: [{ amount, note }], at most 5. [] = 0.
    expenses: jsonb("expenses").$type<{ amount: number; note?: string }[]>().notNull().default([]),
    checkStatus: text("check_status").notNull().default(""), // "" | Reviewed | Verified
    flag: text("flag").notNull().default(""), // the sheet's "Client" column (e.g. "pay back")
    // { [payrollCompanyId]: amount } — sparse, so adding a company needs no migration.
    payroll: jsonb("payroll").$type<Record<string, number>>().notNull().default({}),
  },
  (t) => [uniqueIndex("salary_entries_period_staff_uq").on(t.periodId, t.staffId)],
);

// P1, P2, ... — any number of cash payments per line (the sheet shows P1-P4).
export const salaryPayments = pgTable("salary_payments", {
  id: text("id").primaryKey(),
  entryId: text("entry_id")
    .notNull()
    .references(() => salaryEntries.id, { onDelete: "cascade" }),
  date: text("date").notNull(), // yyyy-mm-dd
  amount: money("amount").notNull(),
  method: text("method").notNull().default("Bank Transfer"),
  reference: text("reference").notNull().default(""),
  notes: text("notes"),
});

// The raw shift export rows, kept so any amount can be traced back to its shifts.
export const salaryShifts = pgTable(
  "salary_shifts",
  {
    id: text("id").primaryKey(),
    periodId: text("period_id")
      .notNull()
      .references(() => salaryPeriods.id, { onDelete: "cascade" }),
    source: text("source").notNull(), // "RSS" | "ESS"
    staffId: text("staff_id").references(() => payrollStaff.id, { onDelete: "set null" }),
    employeeId: text("employee_id").notNull().default(""),
    employeeName: text("employee_name").notNull().default(""),
    ni: text("ni").notNull().default(""),
    date: text("date").notNull().default(""),
    clientName: text("client_name").notNull().default(""),
    siteName: text("site_name").notNull().default(""),
    hours: numeric("hours", { precision: 10, scale: 2, mode: "number" }).notNull().default(0),
    rate: money("rate").notNull().default(0),
    amount: money("amount").notNull().default(0),
    expenses: money("expenses").notNull().default(0),
    penalty: money("penalty").notNull().default(0),
  },
  (t) => [
    index("salary_shifts_period_source_idx").on(t.periodId, t.source),
    index("salary_shifts_staff_idx").on(t.staffId),
  ],
);

// Recycle bin for staff. Deleting a payroll_staff row cascades to their salary /
// payroll lines, so the whole person is stored here first (see
// src/lib/server/staffTrash.ts) and can be restored from the Recycle Bin.
export const staffTrash = pgTable(
  "staff_trash",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id").notNull(),
    name: text("name").notNull(),
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
    deletedBy: text("deleted_by").notNull().default(""),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("staff_trash_staff_idx").on(t.staffId)],
);

// Timesheet Check: sheets that staff send, and the comparison of each row with our own
// shift records. Created by schema/timesheets-migration.sql (run it BEFORE deploying).
export const timesheetSheets = pgTable(
  "timesheet_sheets",
  {
    id: text("id").primaryKey(),
    month: text("month").notNull(), // yyyy-mm
    fileName: text("file_name").notNull(),
    sheetLabel: text("sheet_label").notNull().default(""),
    fileHash: text("file_hash").notNull(),
    format: text("format").notNull().default("excel"), // excel | pdf | photo
    uploadedBy: text("uploaded_by").notNull().default(""),
    uploadedByName: text("uploaded_by_name").notNull().default(""),
    uploadedAt: timestamp("uploaded_at", { withTimezone: true }).notNull().defaultNow(),
    staffId: text("staff_id").references(() => payrollStaff.id, { onDelete: "set null" }),
    matchedBy: text("matched_by").notNull().default("none"), // ni | name | none
    staffConfirmedAt: timestamp("staff_confirmed_at", { withTimezone: true }),
    personName: text("person_name").notNull().default(""),
    personNi: text("person_ni").notNull().default(""),
    personDob: text("person_dob").notNull().default(""),
    personKey: text("person_key").notNull(),
    statedHours: numeric("stated_hours", { precision: 10, scale: 2, mode: "number" }),
    sheetHours: numeric("sheet_hours", { precision: 10, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    recordHours: numeric("record_hours", { precision: 10, scale: 2, mode: "number" })
      .notNull()
      .default(0),
    rowCount: integer("row_count").notNull().default(0),
    issueCount: integer("issue_count").notNull().default(0),
    status: text("status").notNull().default("needs_review"), // ready | needs_review | staff_not_found
    readNote: text("read_note"),
    comparedAt: timestamp("compared_at", { withTimezone: true }),
    /** An approver accepted that the sheet's stated total differs from its rows. */
    statedAcceptedNote: text("stated_accepted_note").notNull().default(""),
    statedAcceptedKey: text("stated_accepted_key").notNull().default(""),
    statedAcceptedByName: text("stated_accepted_by_name").notNull().default(""),
    statedAcceptedAt: timestamp("stated_accepted_at", { withTimezone: true }),
    /** Pay for this sheet (actual hours x rate). null = not calculated yet ("Check again"). */
    payHours: numeric("pay_hours", { precision: 10, scale: 2, mode: "number" }),
    payAmount: money("pay_amount"),
    /** Sheet hours minus record hours on rows that are NOT accepted. null = not calculated yet. */
    openDiff: numeric("open_diff", { precision: 10, scale: 2, mode: "number" }),
  },
  (t) => [
    // Several sheets per person per month are allowed (see timesheet-multi-sheet-migration.sql).
    index("timesheet_sheets_person_month_idx").on(t.personKey, t.month),
    uniqueIndex("timesheet_sheets_file_uq").on(t.fileHash, t.sheetLabel),
    index("timesheet_sheets_month_idx").on(t.month, t.uploadedAt),
    index("timesheet_sheets_staff_idx").on(t.staffId),
  ],
);

export const timesheetRows = pgTable(
  "timesheet_rows",
  {
    id: text("id").primaryKey(),
    sheetId: text("sheet_id")
      .notNull()
      .references(() => timesheetSheets.id, { onDelete: "cascade" }),
    lineNo: integer("line_no").notNull().default(0),
    /** true = a shift from OUR records that is missing on the sheet. */
    fromRecords: boolean("from_records").notNull().default(false),
    date: text("date").notNull().default(""),
    site: text("site").notNull().default(""),
    siteAlt: text("site_alt").notNull().default(""),
    startTime: text("start_time").notNull().default(""),
    endTime: text("end_time").notNull().default(""),
    sheetHours: numeric("sheet_hours", { precision: 10, scale: 2, mode: "number" }),
    rate: money("rate"),
    amount: money("amount"),
    expense: money("expense"),
    uncertain: boolean("uncertain").notNull().default(false),
    parseNote: text("parse_note").notNull().default(""),
    recordHours: numeric("record_hours", { precision: 10, scale: 2, mode: "number" }),
    result: text("result").notNull().default("check_reading"),
    note: text("note").notNull().default(""),
    /** An approver accepted this difference; the reason is kept (empty = not accepted). */
    acceptedNote: text("accepted_note").notNull().default(""),
    acceptedByName: text("accepted_by_name").notNull().default(""),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    /** The hours the approver said were really worked (null = old acceptance, or not accepted). */
    acceptedHours: numeric("accepted_hours", { precision: 10, scale: 2, mode: "number" }),
    /** What this row is paid: pay hours x pay rate. null = not calculated yet. */
    payRate: money("pay_rate"),
    payHours: numeric("pay_hours", { precision: 10, scale: 2, mode: "number" }),
    payAmount: money("pay_amount"),
    /** The salary shift (salary_shifts.id) this row is paired with; an edit updates it. */
    recordShiftId: text("record_shift_id"),
    /** A person's own correction of this row (null = not edited). It wins over everything else. */
    editHours: numeric("edit_hours", { precision: 10, scale: 2, mode: "number" }),
    editRate: money("edit_rate"),
    editNote: text("edit_note").notNull().default(""),
    editedByName: text("edited_by_name").notNull().default(""),
    editedAt: timestamp("edited_at", { withTimezone: true }),
  },
  (t) => [index("timesheet_rows_sheet_idx").on(t.sheetId, t.lineNo)],
);

/**
 * "Accept with a note": an approver reviewed one difference and decided it is fine (e.g. the
 * staff member gave a reason, so no pay is deducted). `rowKey` fingerprints the difference
 * (kind + date + site + the two hour figures), so if the sheet or our records change the
 * fingerprint changes and the acceptance lapses by itself.
 */
export const timesheetAcceptances = pgTable(
  "timesheet_acceptances",
  {
    id: text("id").primaryKey(),
    staffId: text("staff_id")
      .notNull()
      .references(() => payrollStaff.id, { onDelete: "cascade" }),
    month: text("month").notNull(),
    rowKey: text("row_key").notNull(),
    note: text("note").notNull(),
    /** Hours really worked, as decided by the approver (null = accepted before this existed). */
    actualHours: numeric("actual_hours", { precision: 10, scale: 2, mode: "number" }),
    acceptedBy: text("accepted_by").notNull().default(""),
    acceptedByName: text("accepted_by_name").notNull().default(""),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("timesheet_acceptances_uq").on(t.staffId, t.month, t.rowKey)],
);

// Tasks: free-text tasks that an admin gives out (or anyone logs for themselves), with an
// activity history per task. Created by schema/tasks-migration.sql (run it BEFORE deploying).
export const tasks = pgTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    text: text("text").notNull(),
    notes: text("notes").notNull().default(""),
    assigneeId: text("assignee_id").references(() => users.id, { onDelete: "set null" }),
    assigneeName: text("assignee_name").notNull().default(""),
    createdById: text("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull().default(""),
    date: text("date").notNull(), // yyyy-mm-dd, the day the task is for
    status: text("status").notNull().default("todo"), // todo | in_progress | completed | verified
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("tasks_assignee_idx").on(t.assigneeId, t.status, t.date),
    index("tasks_date_idx").on(t.date),
    index("tasks_status_idx").on(t.status, t.date),
  ],
);

export const taskEvents = pgTable(
  "task_events",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    byName: text("by_name").notNull().default(""),
    text: text("text").notNull(),
  },
  (t) => [index("task_events_task_idx").on(t.taskId, t.at)],
);

// Invoice Drafts: links a client name from the shift export to a client, and records which
// client + month already became an invoice. Created by schema/invoice-drafts-migration.sql
// (run it BEFORE deploying).
export const invoiceDraftAliases = pgTable("invoice_draft_aliases", {
  nameKey: text("name_key").primaryKey(),
  shiftName: text("shift_name").notNull(),
  clientId: text("client_id")
    .notNull()
    .references(() => clients.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const invoiceDraftRuns = pgTable(
  "invoice_draft_runs",
  {
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    month: text("month").notNull(), // yyyy-mm
    invoiceId: text("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
    createdByName: text("created_by_name").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("invoice_draft_runs_pk").on(t.clientId, t.month)],
);

// Follow-ups: every chase of an overdue client, and where each client stands (next chase,
// promised date). Created by schema/follow-ups-migration.sql (run it BEFORE deploying).
export const followUpContacts = pgTable(
  "follow_up_contacts",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    method: text("method").notNull(),
    note: text("note").notNull(),
    byId: text("by_id").references(() => users.id, { onDelete: "set null" }),
    byName: text("by_name").notNull().default(""),
  },
  (t) => [index("follow_up_contacts_client_idx").on(t.clientId, t.at)],
);

export const followUpState = pgTable("follow_up_state", {
  clientId: text("client_id")
    .primaryKey()
    .references(() => clients.id, { onDelete: "cascade" }),
  nextFollowUp: text("next_follow_up"),
  promisedDate: text("promised_date"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Approval follow-ups: every chase of a client about UNAPPROVED invoices, and where each client
// stands (next chase, date they said they will approve). Created by
// schema/approval-follow-ups-migration.sql (run it BEFORE deploying).
export const approvalFollowUpContacts = pgTable(
  "approval_follow_up_contacts",
  {
    id: text("id").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    method: text("method").notNull(),
    note: text("note").notNull(),
    byId: text("by_id").references(() => users.id, { onDelete: "set null" }),
    byName: text("by_name").notNull().default(""),
  },
  (t) => [index("approval_follow_up_contacts_client_idx").on(t.clientId, t.at)],
);

export const approvalFollowUpState = pgTable("approval_follow_up_state", {
  clientId: text("client_id")
    .primaryKey()
    .references(() => clients.id, { onDelete: "cascade" }),
  nextFollowUp: text("next_follow_up"),
  promisedDate: text("promised_date"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// Site Sheet module: one flat sheet (not month-based) — see schema/site-sheet-migration.sql.
export const siteSheetRows = pgTable(
  "site_sheet_rows",
  {
    id: text("id").primaryKey(),
    position: integer("position").notNull().default(0),
    siteName: text("site_name").notNull().default(""),
    hours: numeric("hours", { precision: 10, scale: 2, mode: "number" }),
    rate: numeric("rate", { precision: 10, scale: 2, mode: "number" }),
    amountExVat: money("amount_ex_vat").notNull().default(0),
    vatAmount: money("vat_amount").notNull().default(0),
    amountIncVat: money("amount_inc_vat").notNull().default(0),
    invoiceNumber: text("invoice_number").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("site_sheet_rows_position_idx").on(t.position),
    index("site_sheet_rows_invoice_idx").on(t.invoiceNumber),
  ],
);

// Holiday Sheet: the hand-entered "balance (pending)" hours per guard per month
// (see schema/holiday-sheet-migration.sql). Paid holiday hours and the uniform month
// are NOT stored here: they are read live from the payroll sheets.
export const holidayBalances = pgTable(
  "holiday_balances",
  {
    staffId: text("staff_id")
      .notNull()
      .references(() => payrollStaff.id, { onDelete: "cascade" }),
    month: text("month").notNull(), // yyyy-mm
    hours: numeric("hours", { precision: 10, scale: 2, mode: "number" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.month] })],
);

// Holiday Paid Sheet: hours typed by hand. One row REPLACES the payroll figure for that
// guard + payroll company + month; deleting it brings the payroll figure back.
export const holidayPaidEntries = pgTable(
  "holiday_paid_entries",
  {
    staffId: text("staff_id")
      .notNull()
      .references(() => payrollStaff.id, { onDelete: "cascade" }),
    companyId: text("company_id")
      .notNull()
      .references(() => payrollCompanies.id, { onDelete: "cascade" }),
    month: text("month").notNull(), // yyyy-mm
    hours: numeric("hours", { precision: 10, scale: 2, mode: "number" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.companyId, t.month] })],
);

// Hours > NI Weekly: one saved sheet per month (see src/lib/niHours/calc.ts).
export const hoursNiMonths = pgTable("hours_ni_months", {
  month: text("month").primaryKey(),
  data: jsonb("data").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Hourly rate typed on the Holiday Sheet; payroll rates are not touched. */
export const holidayRates = pgTable("holiday_rates", {
  staffId: text("staff_id")
    .primaryKey()
    .references(() => payrollStaff.id, { onDelete: "cascade" }),
  rate: numeric("rate", { precision: 10, scale: 2, mode: "number" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const holidaySettled = pgTable(
  "holiday_settled",
  {
    staffId: text("staff_id")
      .notNull()
      .references(() => payrollStaff.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.year] })],
);
