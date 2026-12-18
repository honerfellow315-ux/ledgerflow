/**
 * Login popups: small toasts (bottom-right) telling the user what needs attention.
 * Mount it ONCE inside the logged-in shell, below <PermissionsProvider>. It renders nothing.
 *
 * How it behaves
 *  - The server (getAlertSummary) decides what this person may see; this file only decides WHEN.
 *  - Popups appear once per login: the keys already shown live in localStorage under
 *    `lf:alerts-seen:<sessionKey>` (the key changes on every login; old ones are deleted).
 *  - New things are picked up by re-checking every ~5 minutes (+/-20%) while the tab is
 *    visible, when the tab comes back after more than 5 minutes, and 10 s after London midnight.
 *    Only keys not yet seen are shown.
 *  - At most 6 individual popups (the first at once, then one every 4 s), then ONE
 *    "+N more need attention" popup. One request per check, never one per popup.
 *  - Errors back off (5, 10, 20, 30 minutes); a 401 stops everything.
 *
 * The work lives in a module level controller, not in React state, so React StrictMode mounting
 * the effect twice can never show a popup twice.
 */
import { useEffect, useRef } from "react";
import { useRouter } from "@tanstack/react-router";
import { toast } from "sonner";
import { getAlertSummary } from "@/lib/actions/loginAlerts";
import { unwrap } from "@/lib/unwrap";
import type { AlertItem, AlertSummary } from "@/lib/alerts/data";
import {
  CHECK_EVERY_MS,
  POPUP_DURATION_MS,
  backoffDelay,
  emptySeen,
  msUntilAfterLondonMidnight,
  nextCheckDelay,
  planPopups,
  popupDelay,
  type SeenState,
} from "@/lib/alerts/queue";

const STORAGE_PREFIX = "lf:alerts-seen:";

/* ----------------------------- storage (never throws) ----------------------------- */

/** Used when localStorage is unavailable, so a reload-free session still does not repeat. */
const memorySeen = new Map<string, SeenState>();

function parseSeen(raw: string | null): SeenState {
  if (!raw) return emptySeen();
  try {
    const v: unknown = JSON.parse(raw);
    if (Array.isArray(v))
      return { keys: v.filter((k): k is string => typeof k === "string"), counted: {} };
    if (v && typeof v === "object") {
      const o = v as { keys?: unknown; counted?: unknown };
      const keys = Array.isArray(o.keys)
        ? o.keys.filter((k): k is string => typeof k === "string")
        : [];
      const counted: SeenState["counted"] = {};
      if (o.counted && typeof o.counted === "object") {
        for (const [k, n] of Object.entries(o.counted as Record<string, unknown>)) {
          if (typeof n === "number" && Number.isFinite(n) && n > 0)
            counted[k as keyof SeenState["counted"]] = n;
        }
      }
      return { keys, counted };
    }
  } catch {
    /* corrupted value: start again for this login */
  }
  return emptySeen();
}

/** Deletes the seen-sets of every other login. */
function dropOtherSessions(sessionKey: string) {
  try {
    const mine = STORAGE_PREFIX + sessionKey;
    const stale: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_PREFIX) && k !== mine) stale.push(k);
    }
    for (const k of stale) localStorage.removeItem(k);
  } catch {
    /* storage unavailable */
  }
  for (const k of [...memorySeen.keys()]) if (k !== sessionKey) memorySeen.delete(k);
}

function loadSeen(sessionKey: string): SeenState {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + sessionKey);
    if (raw !== null) return parseSeen(raw);
  } catch {
    /* fall through to memory */
  }
  return memorySeen.get(sessionKey) ?? emptySeen();
}

function saveSeen(sessionKey: string, state: SeenState) {
  memorySeen.set(sessionKey, state);
  try {
    localStorage.setItem(STORAGE_PREFIX + sessionKey, JSON.stringify(state));
  } catch {
    /* storage full or unavailable: the in-memory copy still prevents repeats */
  }
}

/* ------------------------------------ controller ------------------------------------ */

const statusOf = (err: unknown): number | null => {
  if (typeof Response !== "undefined" && err instanceof Response) return err.status;
  if (err && typeof err === "object" && "status" in err) {
    const s = (err as { status?: unknown }).status;
    if (typeof s === "number") return s;
  }
  return null;
};

type Navigate = (href: string) => void;

const ctl = {
  running: false,
  stoppedFor401: false,
  inFlight: false,
  failures: 0,
  lastAttemptAt: 0,
  navigate: (() => undefined) as Navigate,
  checkTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  midnightTimer: undefined as ReturnType<typeof setTimeout> | undefined,
  popupTimers: [] as ReturnType<typeof setTimeout>[],
};

function showItem(item: AlertItem) {
  const options = {
    id: `lf-alert:${item.key}`,
    description: item.detail,
    duration: POPUP_DURATION_MS,
    action: { label: "Open", onClick: () => ctl.navigate(item.href) },
  };
  if (item.severity === "critical") toast.error(item.title, options);
  else if (item.severity === "warning") toast.warning(item.title, options);
  else toast.info(item.title, options);
}

function schedule(delayMs: number, run: () => void) {
  if (delayMs <= 0) {
    run();
    return;
  }
  ctl.popupTimers.push(setTimeout(run, delayMs));
}

function handleSummary(summary: AlertSummary) {
  dropOtherSessions(summary.sessionKey);
  // Read the seen-set right now (another tab of the same login may have shown things).
  const plan = planPopups(summary, loadSeen(summary.sessionKey));
  // Marked as seen BEFORE anything is shown, so a second tab or a re-check cannot repeat them.
  saveSeen(summary.sessionKey, plan.nextSeen);

  plan.individual.forEach((item, i) => schedule(popupDelay(i), () => showItem(item)));
  const s = plan.summary;
  if (s) {
    schedule(popupDelay(plan.individual.length), () =>
      toast(s.title, {
        id: "lf-alert-summary",
        description: s.description,
        duration: POPUP_DURATION_MS,
        action: { label: "Review", onClick: () => ctl.navigate(s.href) },
      }),
    );
  }
}

function scheduleNextCheck() {
  clearTimeout(ctl.checkTimer);
  if (!ctl.running || ctl.stoppedFor401) return;
  const delay = ctl.failures > 0 ? backoffDelay(ctl.failures) : nextCheckDelay();
  ctl.checkTimer = setTimeout(() => {
    // Only poll while the tab is visible; coming back to the tab triggers its own check.
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      scheduleNextCheck();
      return;
    }
    void check();
  }, delay);
}

async function check() {
  if (!ctl.running || ctl.stoppedFor401 || ctl.inFlight) return;
  ctl.inFlight = true;
  ctl.lastAttemptAt = Date.now();
  try {
    const summary = await unwrap(getAlertSummary());
    ctl.failures = 0;
    if (ctl.running) handleSummary(summary);
  } catch (err) {
    if (statusOf(err) === 401) {
      ctl.stoppedFor401 = true; // logged out: stop completely
      clearTimeout(ctl.checkTimer);
      clearTimeout(ctl.midnightTimer);
      return;
    }
    ctl.failures += 1; // 5, 10, 20, then 30 minutes between tries
  } finally {
    ctl.inFlight = false;
    scheduleNextCheck();
  }
}

function scheduleMidnight() {
  clearTimeout(ctl.midnightTimer);
  if (!ctl.running || ctl.stoppedFor401) return;
  ctl.midnightTimer = setTimeout(() => {
    void check();
    scheduleMidnight(); // always plan the next one (also right after a late wake-up)
  }, msUntilAfterLondonMidnight());
}

function onVisible() {
  if (!ctl.running || document.visibilityState !== "visible") return;
  const gap = ctl.failures > 0 ? backoffDelay(ctl.failures) : CHECK_EVERY_MS;
  if (Date.now() - ctl.lastAttemptAt > gap) void check();
}

function start(navigate: Navigate) {
  ctl.navigate = navigate;
  if (ctl.running) return;
  ctl.running = true;
  ctl.stoppedFor401 = false;
  ctl.failures = 0;
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  scheduleMidnight();
  void check(); // the first check, straight away (a check already in flight is reused)
  scheduleNextCheck();
}

function stop() {
  ctl.running = false;
  clearTimeout(ctl.checkTimer);
  clearTimeout(ctl.midnightTimer);
  for (const t of ctl.popupTimers) clearTimeout(t);
  ctl.popupTimers = [];
  document.removeEventListener("visibilitychange", onVisible);
  window.removeEventListener("focus", onVisible);
}

/* ------------------------------------ component ------------------------------------ */

export function NotificationPopups(): null {
  const router = useRouter();
  const navigateRef = useRef<Navigate>(() => undefined);
  navigateRef.current = (href) => router.history.push(href);

  useEffect(() => {
    start((href) => navigateRef.current(href));
    return stop;
  }, []);

  return null;
}
