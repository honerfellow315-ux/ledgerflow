/**
 * Approval follow-ups: types and small rules shared by the screen and the server.
 * Same idea as the overdue Follow-ups: the list has ONE ROW PER INVOICE (approved or not), and every
 * invoice is chased on its own: its own contact history, its own "follow up again on" date and
 * its own promised date. No emails are sent. The figures come from
 * src/lib/server/approvalFollowUps.ts, which uses the same invoice maths as the rest of the app
 * (buildInvoiceViews).
 */
import type { InvoiceStatus } from "../ledger/types";
import type { Contact, FollowState } from "../followUps/data";

/** One row of the list: a single invoice, never merged with the client's other invoices. */
export interface ApprovalRow {
  /** The invoice id. */
  id: string;
  clientId: string;
  client: string;
  number: string;
  invoiceDate: string;
  approved: boolean;
  /** Invoice total including VAT. */
  total: number;
  /** What is still owed after payments and credit notes. */
  outstanding: number;
  status: InvoiceStatus;
  /** Whole days since the invoice date. */
  daysWaiting: number;
  nextFollowUp: string | null;
  /** The date the client said they will approve (or settle) this invoice. */
  promisedDate: string | null;
  /** The promised date has passed and the invoice is still unapproved. */
  promiseMissed: boolean;
  state: FollowState;
  contactCount: number;
  lastContact: { method: string; at: string; note: string } | null;
}

export interface InvoiceApprovalFollowUp {
  id: string;
  clientId: string;
  client: string;
  number: string;
  invoiceDate: string;
  approved: boolean;
  total: number;
  outstanding: number;
  status: InvoiceStatus;
  daysWaiting: number;
  /** This invoice's own chases, plus older chases made against the whole client. */
  contacts: Contact[];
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
