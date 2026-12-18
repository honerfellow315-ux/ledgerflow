/**
 * Login alerts: the PURE rules (no React, no browser, no database) for deciding what to show
 * now. Used by the popups component and by the server (to pick the most urgent items), and
 * unit-tested by scripts/login-alerts-check.ts.
 *
 * Vocabulary: an "item" is one alert row. The server sends at most MAX_ITEMS of them but also
 * `total` and `counts` for ALL of them, so the "+N more" popup can say "+1,794 more" even
 * though only 30 items travelled to the browser.
 */
import type { AlertItem, AlertKind, AlertSeverity, AlertSummary } from "./data";

/** How many items the server sends. */
export const MAX_ITEMS = 30;
/** At most this many individual popups per check; the rest go into ONE summary popup. */
export const MAX_INDIVIDUAL = 6;
/** Gap between two popups. The first one is shown immediately. */
export const POPUP_GAP_MS = 4_000;
/** How long one popup stays on screen. */
export const POPUP_DURATION_MS = 10_000;
/** Largest seen-set kept in the browser (a safety net, normal use is far below it). */
export const MAX_SEEN_KEYS = 2_000;

export const SEVERITY_ORDER: Record<AlertSeverity, number> = { critical: 0, warning: 1, info: 2 };

export const ALL_KINDS: readonly AlertKind[] = [
  "invoice_overdue",
  "invoice_due_today",
  "invoice_unapproved",
  "task_overdue",
  "task_due_today",
  "task_to_verify",
  "follow_up_due",
  "approval_follow_up_due",
];

export const KIND_SEVERITY: Record<AlertKind, AlertSeverity> = {
  invoice_overdue: "critical",
  invoice_due_today: "warning",
  invoice_unapproved: "info",
  task_overdue: "critical",
  task_due_today: "warning",
  task_to_verify: "info",
  follow_up_due: "warning",
  approval_follow_up_due: "warning",
};

/** Default page for a kind (the server may send a different href when the user lacks access). */
export const KIND_HREF: Record<AlertKind, string> = {
  invoice_overdue: "/follow-ups",
  invoice_due_today: "/invoices",
  invoice_unapproved: "/invoices",
  task_overdue: "/tasks",
  task_due_today: "/tasks",
  task_to_verify: "/tasks",
  follow_up_due: "/follow-ups",
  approval_follow_up_due: "/approval-follow-ups",
};

export type AlertGroup = "invoices" | "tasks" | "followUps";

export const KIND_GROUP: Record<AlertKind, AlertGroup> = {
  invoice_overdue: "invoices",
  invoice_due_today: "invoices",
  invoice_unapproved: "invoices",
  task_overdue: "tasks",
  task_due_today: "tasks",
  task_to_verify: "tasks",
  follow_up_due: "followUps",
  approval_follow_up_due: "followUps",
};

export const emptyCounts = (): Record<AlertKind, number> => ({
  invoice_overdue: 0,
  invoice_due_today: 0,
  invoice_unapproved: 0,
  task_overdue: 0,
  task_due_today: 0,
  task_to_verify: 0,
  follow_up_due: 0,
  approval_follow_up_due: 0,
});

/* ------------------------------------------------------------------ *
 * Server side: which 30 items to send
 * ------------------------------------------------------------------ */

/**
 * Picks the `limit` most urgent items from one list per kind (each list already in the order
 * the server wants, most urgent first). Critical first, then warning, then info. Inside a
 * severity the kinds take turns (round robin), so 1,800 overdue invoices cannot hide the five
 * overdue tasks.
 */
export function pickMostUrgent(
  lists: Partial<Record<AlertKind, AlertItem[]>>,
  limit = MAX_ITEMS,
): AlertItem[] {
  const out: AlertItem[] = [];
  for (const severity of ["critical", "warning", "info"] as const) {
    const queues = ALL_KINDS.filter((k) => KIND_SEVERITY[k] === severity)
      .map((k) => [...(lists[k] ?? [])])
      .filter((q) => q.length > 0);
    let i = 0;
    while (out.length < limit && queues.some((q) => i < q.length)) {
      for (const q of queues) {
        const item = q[i];
        if (item && out.length < limit) out.push(item);
      }
      i += 1;
    }
    if (out.length >= limit) break;
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * Browser side: what to show now
 * ------------------------------------------------------------------ */

/**
 * What the browser remembers for this login.
 *  - keys: alerts already shown (or summarised) this login.
 *  - counted: per kind, the server's count at the last check. Items the server counted but did
 *    not send (only 30 travel) are announced once in a "+N more" popup; the baseline stops the
 *    same 1,770 hidden items being announced again 5 minutes later, while a genuinely new
 *    item (count goes up) is still noticed.
 */
export interface SeenState {
  keys: string[];
  counted: Partial<Record<AlertKind, number>>;
}

export const emptySeen = (): SeenState => ({ keys: [], counted: {} });

export interface SummaryPopup {
  /** Items not shown one by one (always at least 1). */
  count: number;
  title: string;
  description: string;
  href: string;
}

export interface PopupPlan {
  /** Show these one by one (at most MAX_INDIVIDUAL), in this order. */
  individual: AlertItem[];
  /** ONE closing popup, or null when everything unseen was shown individually. */
  summary: SummaryPopup | null;
  /** Store this as the seen state once the plan has been accepted. */
  nextSeen: SeenState;
}

/** Critical first, then warning, then info; within a severity the server order is kept. */
export function sortBySeverity(items: readonly AlertItem[]): AlertItem[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.item.severity] - SEVERITY_ORDER[b.item.severity] || a.index - b.index,
    )
    .map((x) => x.item);
}

export function formatCount(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString("en-GB");
}

export function summaryTitle(count: number): string {
  return count === 1 ? "+1 more needs attention" : `+${formatCount(count)} more need attention`;
}

const GROUP_LABEL: Record<AlertGroup, (n: number) => string> = {
  invoices: (n) => `${formatCount(n)} invoice ${n === 1 ? "alert" : "alerts"}`,
  tasks: (n) => `${formatCount(n)} ${n === 1 ? "task" : "tasks"}`,
  followUps: (n) => `${formatCount(n)} ${n === 1 ? "follow-up" : "follow-ups"}`,
};

/** "12 invoice alerts · 8 tasks · 3 follow-ups" (biggest group first, empty groups left out). */
export function summaryDescription(byKind: Partial<Record<AlertKind, number>>): string {
  const groups: Record<AlertGroup, number> = { invoices: 0, tasks: 0, followUps: 0 };
  for (const kind of ALL_KINDS) groups[KIND_GROUP[kind]] += Math.max(0, byKind[kind] ?? 0);
  const order: AlertGroup[] = ["invoices", "tasks", "followUps"];
  return order
    .filter((g) => groups[g] > 0)
    .sort((a, b) => groups[b] - groups[a] || order.indexOf(a) - order.indexOf(b))
    .map((g) => GROUP_LABEL[g](groups[g]))
    .join(" · ");
}

/** Page for the "Review" button: the page of the largest group (and the largest kind in it). */
export function summaryHref(
  byKind: Partial<Record<AlertKind, number>>,
  knownItems: readonly AlertItem[] = [],
): string {
  const groups: Record<AlertGroup, number> = { invoices: 0, tasks: 0, followUps: 0 };
  for (const kind of ALL_KINDS) groups[KIND_GROUP[kind]] += Math.max(0, byKind[kind] ?? 0);
  const order: AlertGroup[] = ["invoices", "tasks", "followUps"];
  const best = [...order].sort(
    (a, b) => groups[b] - groups[a] || order.indexOf(a) - order.indexOf(b),
  )[0]!;
  const kind = ALL_KINDS.filter((k) => KIND_GROUP[k] === best).sort(
    (a, b) => (byKind[b] ?? 0) - (byKind[a] ?? 0) || ALL_KINDS.indexOf(a) - ALL_KINDS.indexOf(b),
  )[0]!;
  // The server may have chosen a different page for this person (e.g. no Follow-ups access).
  return knownItems.find((i) => i.kind === kind)?.href ?? KIND_HREF[kind];
}

/**
 * Decides what to show for one check.
 *
 * - Items whose key is already in `seen` are skipped.
 * - At most `maxIndividual` unseen items are shown one by one (severity order).
 * - Everything else unseen becomes ONE "+N more need attention" popup. N counts the unseen
 *   items that were sent but not shown, plus the items the server counted in `counts` but did
 *   not send (only those that are new since the previous check).
 * - Every shown AND summarised key goes into `nextSeen`.
 */
export function planPopups(
  summary: AlertSummary,
  seen: SeenState = emptySeen(),
  maxIndividual: number = MAX_INDIVIDUAL,
): PopupPlan {
  const seenKeys = new Set(seen.keys);
  // Per kind: how many of the sent items this login has already seen (see the baseline below).
  const seenSent = emptyCounts();
  for (const i of summary.items) if (seenKeys.has(i.key)) seenSent[i.kind] += 1;
  const unseen = sortBySeverity(summary.items).filter((i) => {
    if (seenKeys.has(i.key)) return false;
    seenKeys.add(i.key); // also drops a duplicate key inside the same response
    return true;
  });
  const individual = unseen.slice(0, Math.max(0, maxIndividual));
  const rest = unseen.slice(individual.length);

  // Per kind: unseen items that were sent, and items the server counted but did not send.
  const unseenSent = emptyCounts();
  for (const item of unseen) unseenSent[item.kind] += 1;
  const moreByKind: Partial<Record<AlertKind, number>> = {};
  for (const item of rest) moreByKind[item.kind] = (moreByKind[item.kind] ?? 0) + 1;
  const nextCounted: Partial<Record<AlertKind, number>> = {};
  for (const kind of ALL_KINDS) {
    const now = Math.max(0, summary.counts[kind] ?? 0);
    // No baseline for a kind we have already shown items of (an older stored format): assume
    // nothing is hidden rather than announcing items the person has effectively seen.
    const baseline = seen.counted[kind] ?? (seenSent[kind] > 0 ? now : 0);
    // New since the last check (everything, on the first check of a login)...
    const added = Math.max(0, now - baseline);
    // ...minus the ones that came with their own item above; the rest were never sent.
    const hidden = Math.max(0, added - unseenSent[kind]);
    if (hidden > 0) moreByKind[kind] = (moreByKind[kind] ?? 0) + hidden;
    if (now > 0) nextCounted[kind] = now;
  }

  const count = ALL_KINDS.reduce((sum, k) => sum + (moreByKind[k] ?? 0), 0);
  const summaryPopup: SummaryPopup | null =
    count > 0
      ? {
          count,
          title: summaryTitle(count),
          description: summaryDescription(moreByKind),
          href: summaryHref(moreByKind, [...rest, ...individual]),
        }
      : null;

  const keys = [...seen.keys, ...individual.map((i) => i.key), ...rest.map((i) => i.key)];
  const dedup = [...new Set(keys)].slice(-MAX_SEEN_KEYS);
  return {
    individual,
    summary: summaryPopup,
    nextSeen: { keys: dedup, counted: nextCounted },
  };
}

/** Delay (ms after the check) before popup number `index` (0 based); the summary comes last. */
export const popupDelay = (index: number): number => index * POPUP_GAP_MS;

/* ------------------------------------------------------------------ *
 * Timing helpers (pure, so they can be tested)
 * ------------------------------------------------------------------ */

export const CHECK_EVERY_MS = 5 * 60_000;
export const JITTER = 0.2;
export const MIDNIGHT_GRACE_MS = 10_000;
/** Back-off after an error: 5 min, 10, 20, then 30 at most. */
export const BACKOFF_STEPS_MS = [5, 10, 20, 30].map((m) => m * 60_000);

/** 5 minutes with +/-20% random jitter. `rand` is Math.random (injectable for tests). */
export function nextCheckDelay(rand: () => number = Math.random): number {
  const factor = 1 + (rand() * 2 - 1) * JITTER;
  return Math.round(CHECK_EVERY_MS * factor);
}

/** Delay after `failures` errors in a row (1 = first error). */
export function backoffDelay(failures: number): number {
  const i = Math.min(Math.max(failures, 1), BACKOFF_STEPS_MS.length) - 1;
  return BACKOFF_STEPS_MS[i]!;
}

/** The yyyy-mm-dd of `now` in Europe/London. */
export function londonDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(now);
}

/** Milliseconds from `now` to 10 s after the next Europe/London midnight. */
export function msUntilAfterLondonMidnight(now: Date = new Date()): number {
  const today = londonDay(now);
  // Binary search for the moment the London date flips. 26 hours ahead is always past the next
  // midnight (a day is 23 to 25 hours long), so `hi` is on a later date and `lo` on today.
  let lo = now.getTime();
  let hi = lo + 26 * 3_600_000;
  while (hi - lo > 1_000) {
    const mid = Math.floor((lo + hi) / 2);
    if (londonDay(new Date(mid)) === today) lo = mid;
    else hi = mid;
  }
  return Math.max(1_000, hi - now.getTime() + MIDNIGHT_GRACE_MS);
}
