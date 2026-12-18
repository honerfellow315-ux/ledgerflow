/**
 * Login alerts: types shared by the server (src/lib/server/loginAlerts.ts) and the popups
 * (src/components/app/NotificationPopups.tsx). Types only, no code.
 * The server decides what each person may see; the browser only decides when to show it.
 */
export type AlertKind =
  | "invoice_overdue"
  | "invoice_due_today"
  | "invoice_unapproved"
  | "task_overdue"
  | "task_due_today"
  | "task_to_verify"
  | "follow_up_due"
  | "approval_follow_up_due";

export type AlertSeverity = "critical" | "warning" | "info";

export interface AlertItem {
  /** Stable id of this alert in its CURRENT state, e.g. "invoice_overdue:<clientId>". */
  key: string;
  kind: AlertKind;
  severity: AlertSeverity;
  /** Short, e.g. "ESS Ltd: 3 overdue invoices". */
  title: string;
  /** One line, e.g. "£4,210.00 overdue, oldest 12 days". */
  detail: string;
  /** In-app path, e.g. "/follow-ups". */
  href: string;
}

export interface AlertSummary {
  /** sha256 hex of ("alerts:" + session id); never the raw session id. */
  sessionKey: string;
  /** yyyy-mm-dd (Europe/London). */
  londonToday: string;
  /** ALL matching items (not only the ones returned). */
  total: number;
  counts: Record<AlertKind, number>;
  /** The 30 most urgent only (critical first, then warning, then info). */
  items: AlertItem[];
}
