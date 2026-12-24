import { useLedger } from "@/lib/ledger/store";
import { processStatusText } from "@/lib/ledger/processStatus";
import type { CSSProperties } from "react";
import { formatDate, formatMoney } from "@/lib/ledger/calc";
import type { Client, Settings } from "@/lib/ledger/types";
import type { OutstandingRow } from "@/routes/statements.index";

const DUE_STATUS_LABEL = { due: "Due", overdue: "Overdue" } as const;

/**
 * Print-only "Invoice Statement". It is the part of the account statement that sits ABOVE the
 * Account Ledger, copied exactly: letterhead / business header, "Statement for" block, the three
 * summary boxes (Total Outstanding, Overdue Amount, Due Amount) and the Outstanding Invoices table.
 * There is no account ledger, no running balance, no totals summary and no credit-note
 * reconciliation here.
 *
 * It reuses the page frame, letterhead handling and `sd-*` classes of the account statement
 * (StatementDocument / StatementDocumentSafari in routes/statements.index.tsx), so it prints on the
 * billing company's saved letterhead through the same window.print() path. Those two components
 * are untouched; only one of the statement documents is rendered at a time.
 */
export function InvoiceStatusDocument({
  settings,
  client,
  endClientLabel,
  outstandingInvoices,
  outstandingTotals,
  statementDate,
  safari,
}: {
  settings: Settings;
  client: Client;
  endClientLabel?: string | undefined;
  /** Unpaid invoices for this client, already narrowed to the on-screen Due/Overdue filter. */
  outstandingInvoices: OutstandingRow[];
  /** Always the full (unfiltered) totals, matching the three summary boxes on screen. */
  outstandingTotals: { total: number; overdue: number; due: number };
  statementDate: string;
  /** Same switch as the account statement: Safari/iOS needs the other letterhead technique. */
  safari: boolean;
}) {
  const { data } = useLedger();
  const contact = [settings.businessEmail, settings.businessPhone].filter((v) => v.trim());

  const letterhead = (settings.businessLetterhead ?? "").trim();
  const marginTop = settings.letterheadMarginTop ?? 0;
  const marginBottom = settings.letterheadMarginBottom ?? 0;
  const pageMarginTop = letterhead ? marginTop : 14;
  const pageMarginBottom = letterhead ? marginBottom : 14;
  const pageSideMarginMm = 12;

  const letterheadStyle =
    safari && letterhead
      ? ({ "--sd-letterhead-image": `url(${letterhead})` } as CSSProperties)
      : undefined;
  const wrapperClass = safari ? "statement-doc-safari" : "statement-doc";

  return (
    <div
      className={letterhead ? `${wrapperClass} has-letterhead` : wrapperClass}
      style={letterheadStyle}
    >
      {!safari && letterhead ? <img className="sd-letterhead-bg" src={letterhead} alt="" /> : null}
      <table className="sd-page">
        <thead>
          <tr>
            <td style={{ height: `${pageMarginTop}mm` }} />
          </tr>
        </thead>
        <tfoot>
          <tr>
            <td style={{ height: `${pageMarginBottom}mm` }} />
          </tr>
        </tfoot>
        <tbody>
          <tr>
            <td className="sd-page-body" style={{ padding: `0 ${pageSideMarginMm}mm` }}>
              <header className="sd-head">
                {letterhead ? (
                  <div />
                ) : (
                  <div>
                    {settings.businessName.trim() ? (
                      <h1 className="sd-business">{settings.businessName}</h1>
                    ) : null}
                    {settings.businessAddress.trim() ? (
                      <p className="sd-lines">{settings.businessAddress}</p>
                    ) : null}
                    {contact.length > 0 ? <p className="sd-lines">{contact.join("\n")}</p> : null}
                    {settings.vatNumber.trim() ? (
                      <p className="sd-lines">VAT No. {settings.vatNumber}</p>
                    ) : null}
                    {settings.companyNumber.trim() ? (
                      <p className="sd-lines">Company No. {settings.companyNumber}</p>
                    ) : null}
                  </div>
                )}
                <div className="sd-title-block">
                  <h2 className="sd-title">Statement of Account</h2>
                  <p className="sd-lines">Statement date: {formatDate(statementDate)}</p>
                  {client.accountReference ? (
                    <p className="sd-lines">Account ref: {client.accountReference}</p>
                  ) : null}
                </div>
              </header>

              <section className="sd-client">
                <p className="sd-label">Statement for</p>
                <p className="sd-client-name">{client.company}</p>
                <p className="sd-lines">{client.name}</p>
                {endClientLabel ? <p className="sd-lines">Client: {endClientLabel}</p> : null}
                {client.address ? <p className="sd-lines">{client.address}</p> : null}
                {client.vatNumber ? <p className="sd-lines">VAT No. {client.vatNumber}</p> : null}
              </section>

              {outstandingTotals.total > 0.004 ? (
                <section className="sd-outstanding">
                  <div className="sd-ob-grid">
                    <div className="sd-ob-box sd-ob-total">
                      <p className="sd-ob-label">Total Outstanding</p>
                      <p className="sd-ob-value">{formatMoney(outstandingTotals.total)}</p>
                    </div>
                    <div className="sd-ob-box sd-ob-overdue">
                      <p className="sd-ob-label">Overdue Amount</p>
                      <p className="sd-ob-value">{formatMoney(outstandingTotals.overdue)}</p>
                    </div>
                    <div className="sd-ob-box sd-ob-due">
                      <p className="sd-ob-label">Due Amount</p>
                      <p className="sd-ob-value">{formatMoney(outstandingTotals.due)}</p>
                    </div>
                  </div>
                  {outstandingInvoices.length > 0 ? (
                    <table className="sd-ob-table">
                      <thead>
                        <tr>
                          <th>Invoice Date</th>
                          <th>Invoice No.</th>
                          <th className="sd-num">Outstanding</th>
                          <th>Due Date</th>
                          <th>Status</th>
                          {outstandingInvoices.some((r) =>
                            processStatusText(r, data.invoices, data.creditNotes),
                          ) ? (
                            <th>Process Status</th>
                          ) : null}
                          <th className="sd-num">Ageing</th>
                          <th>Description</th>
                          <th>PO No.</th>
                        </tr>
                      </thead>
                      <tbody>
                        {outstandingInvoices.map((r) => (
                          <tr key={r.id}>
                            <td className="sd-nowrap">{formatDate(r.invoiceDate)}</td>
                            <td className="sd-nowrap">{r.number}</td>
                            <td className="sd-num">
                              {formatMoney(r.effectiveOutstanding)}
                              {r.credited > 0.004 ? (
                                <div style={{ fontSize: "0.85em", opacity: 0.7 }}>
                                  after {formatMoney(r.credited)} credit note deducted
                                </div>
                              ) : null}
                              {r.creditApplied > 0.004 ? (
                                <div style={{ fontSize: "0.85em", opacity: 0.7 }}>
                                  after {formatMoney(r.creditApplied)} credit applied
                                </div>
                              ) : null}
                            </td>
                            <td className="sd-nowrap">{formatDate(r.dueDate)}</td>
                            <td
                              className={
                                r.dueStatus === "overdue" ? "sd-status-overdue" : "sd-status-due"
                              }
                            >
                              {DUE_STATUS_LABEL[r.dueStatus]}
                            </td>
                            {outstandingInvoices.some((x) =>
                              processStatusText(x, data.invoices, data.creditNotes),
                            ) ? (
                              <td>
                                {processStatusText(r, data.invoices, data.creditNotes) || "—"}
                              </td>
                            ) : null}
                            <td className="sd-num">{r.dueStatus === "overdue" ? r.ageing : "—"}</td>
                            <td>{r.description || "—"}</td>
                            <td className="sd-nowrap">{r.poReference || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ) : null}
                </section>
              ) : (
                <p className="sd-empty">There are no outstanding invoices for this client.</p>
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
