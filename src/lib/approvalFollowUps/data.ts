/**
 * Approval follow-ups: types and small rules shared by the screen and the server.
 * Same idea as the overdue Follow-ups, but for invoices that are still UNAPPROVED:
 * note every chase and keep track of when the client said they will approve.
 * No emails are sent. The figures come from src/lib/server/approvalFollowUps.ts, which uses
 * the same invoice maths as the rest of the app (buildInvoiceViews).
 */
import type { InvoiceStatus } from "../ledger/types";

export interface UnapprovedInvoice {
  id: string;
  number: string;
  invoiceDate: string;
  /** Invoice total including VAT. */
  total: number;
  /** What is still owed after payments and credit notes. */
  outstanding: number;
  status: InvoiceStatus;
  /** Whole days since the invoice date. */
  daysWaiting: number;
}

/** Any invoice of a client in the month-wise view, approved or not. */
export interface ClientInvoice extends UnapprovedInvoice {
  approved: boolean;
}

/** One row of the list: a client with at least one unapproved invoice. */
export interface ApprovalClient {
  id: string;
  client: string;
  /** Total of the client's unapproved invoices (inc VAT). */
  amount: number;
  invoiceCount: number;
  /** Days the oldest unapproved invoice has been waiting. */
  oldest: number;
  nextFollowUp: string | null;
  /** The date the client said they will approve. */
  promisedDate: string | null;
  /** That date has passed and the invoices are still unapproved. */
  promiseMissed: boolean;
  state: "overdue" | "today" | "later" | "none";
  contactCount: number;
  lastContact: { method: string; at: string; note: string } | null;
}

export interface ClientApprovalFollowUp {
  id: string;
  client: string;
  invoices: UnapprovedInvoice[];
  /** Every invoice of the client (approved and unapproved), newest first. */
  allInvoices: ClientInvoice[];
  contacts: { id: string; at: string; method: string; note: string; by: string }[];
  /** How many contacts exist in all (the list shows the latest 100). */
  contactCount: number;
}

export const WAIT_BUCKETS: { label: string; min: number; max: number }[] = [
  { label: "0 to 30 days", min: 0, max: 30 },
  { label: "31 to 60 days", min: 31, max: 60 },
  { label: "61 to 90 days", min: 61, max: 90 },
  { label: "Over 90 days", min: 91, max: Infinity },
];

export const waitTone = (days: number): "warn" | "bad" => (days > 60 ? "bad" : "warn");
