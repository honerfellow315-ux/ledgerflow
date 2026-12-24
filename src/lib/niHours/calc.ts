export type Guard = {
  key: string;
  ni: string;
  name: string;
  days: Record<string, number>; // day of month -> RSS + ESS schedule hours
  alloc: number[]; // NI hours per week
  ref: number;
  note?: string; // reference name or any comment
  mode: "" | "all" | "none";
};
export type NiMonth = { starts: number[]; guards: Guard[] };

export const r2 = (n: number) => Math.round(n * 100) / 100;
export const sum = (a: number[]) => r2(a.reduce((t, n) => t + (n || 0), 0));
const lastDay = (m: string) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5), 0)).getUTCDate();

/** Monday-to-Sunday weeks, clipped to the month. */
export function defaultStarts(month: string) {
  const out = [1];
  for (let d = 2; d <= lastDay(month); d++)
    if (new Date(`${month}-${String(d).padStart(2, "0")}T00:00:00Z`).getUTCDay() === 1) out.push(d);
  return out;
}
export const weeks = (month: string, starts: number[]) =>
  starts.map((from, i) => ({ from, to: (starts[i + 1] ?? lastDay(month) + 1) - 1 }));

type W = { from: number; to: number };
export const work = (g: Guard, ws: W[]) =>
  ws.map((w) =>
    sum(
      Object.entries(g.days)
        .filter(([d]) => +d >= w.from && +d <= w.to)
        .map(([, h]) => h),
    ),
  );
export const alloc = (g: Guard, ws: W[]) =>
  g.mode === "all" ? work(g, ws) : ws.map((_, i) => (g.mode === "none" ? 0 : (g.alloc[i] ?? 0)));
/** Split a monthly NI total over the weeks by number of days; the last week takes the rounding. */
export function split(total: number, ws: W[]) {
  const n = sum(ws.map((w) => w.to - w.from + 1));
  const out = ws.map((w) => r2((total * (w.to - w.from + 1)) / n));
  out[out.length - 1] = r2(total - sum(out.slice(0, -1)));
  return out;
}

const cleanNi = (v: string) =>
  v.toUpperCase().replace(/\s/g, "").replace(/А/g, "A").replace(/В/g, "B").replace(/С/g, "C");

const cleanName = (v: string) =>
  v
    .toUpperCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/** One guard = NI number AND name, so two people typed with the same NI are never added together. */
export const guardKey = (ni: string, name: string) =>
  ni ? `${ni}|${cleanName(name)}` : `name:${cleanName(name)}`;

const words = (name: string) =>
  cleanName(name.replace(/\(.*?\)/g, " "))
    .replace(/(.)\1+/gu, "$1")
    .split(" ")
    .filter(Boolean)
    // Common spellings of one name, so the RSS and ESS rows of a guard still join.
    .map((w) => (/^(MUHAMAD|MOHAMAD|MUHAMED|MOHAMED|MOHD|MUHD)$/.test(w) ? "MUHAMAD" : w));
/** Same spelling apart from "(Hull)", doubled letters or a left-out middle word. */
export function sameName(a: string, b: string) {
  const [x, y] = [words(a), words(b)].sort((p, q) => p.length - q.length);
  return x!.length > 0 && x!.every((w) => y!.includes(w));
}

/** One line per guard: RSS + ESS rows with the same NI and a matching name are added together. */
export function mergeByNi(guards: Guard[]) {
  const out: Guard[] = [];
  for (const g of guards) {
    const t = g.ni ? out.find((o) => o.ni === g.ni && sameName(o.name, g.name)) : undefined;
    if (!t) {
      out.push({ ...g, days: { ...g.days }, alloc: [...g.alloc] });
      continue;
    }
    for (const [d, h] of Object.entries(g.days)) t.days[d] = r2((t.days[d] ?? 0) + h);
    for (let i = 0; i < g.alloc.length; i++) t.alloc[i] = r2((t.alloc[i] ?? 0) + (g.alloc[i] ?? 0));
    t.ref = r2(t.ref + g.ref);
    t.note = [t.note, g.note].filter(Boolean).join("; ");
    t.mode = t.mode || g.mode;
    if (g.name.length < t.name.length) {
      t.name = g.name;
      t.key = guardKey(t.ni, g.name);
    }
  }
  return out;
}

/** NI numbers that appear under more than one name. */
export function sharedNis(guards: Guard[]) {
  const seen = new Set<string>();
  const out = new Set<string>();
  for (const g of guards) if (g.ni) (seen.has(g.ni) ? out : seen).add(g.ni);
  return out;
}

/** Removes one week's worked hours and NI entries. */
export function removeWeek(guards: Guard[], w: { from: number; to: number }, i: number) {
  return guards
    .map((g) => ({
      ...g,
      days: Object.fromEntries(Object.entries(g.days).filter(([d]) => +d < w.from || +d > w.to)),
      alloc: g.alloc.map((v, j) => (j === i ? 0 : v)),
    }))
    .filter((g) => Object.keys(g.days).length);
}

/** Excel may hold hours as a time (12:00) instead of the number 12. */
const toHours = (v: unknown) =>
  v instanceof Date ? (v.getTime() - Date.UTC(1899, 11, 30)) / 3_600_000 : Number(v);

/** Reads the RSS and ESS tabs of the chosen file(s); keeps NI entries already made. */
export async function readSheets(files: File[], month: string, old: Guard[]) {
  const ExcelJS = (await import("exceljs")).default;
  const map = new Map<string, Guard>(
    old.map((g) => {
      const key = guardKey(g.ni, g.name);
      return [key, { ...g, key, days: { ...g.days } }];
    }),
  );
  // Schedule hours from this upload only, by guard then day.
  const fresh = new Map<string, Record<string, number>>();
  const dates = new Set<string>();
  const found = new Set<string>();
  let skipped = 0;
  for (const file of files) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await file.arrayBuffer());
    for (const ws of wb.worksheets) {
      const tab = ws.name.trim().toUpperCase();
      if (tab !== "RSS" && tab !== "ESS") continue;
      let col: Record<string, number> | null = null;
      ws.eachRow((row) => {
        const val = (i: number): unknown => {
          const v = row.getCell(i).value as unknown;
          return v && typeof v === "object" && "result" in v ? v.result : v;
        };
        if (!col) {
          const head: Record<string, number> = {};
          row.eachCell((c, i) => (head[String(c.value).trim().toLowerCase()] = i));
          if (head["officer"] && head["n.i. number"] && head["date"] && head["schedule hours"])
            col = head;
          return;
        }
        // exceljs repeats a merged value in every covered row: count it only once (type 1 = Merge).
        if (row.getCell(col["schedule hours"]!).type === 1) return;
        const date = val(col["date"]!);
        const hours = toHours(val(col["schedule hours"]!));
        const name = String(val(col["officer"]!) ?? "").trim();
        if (!(date instanceof Date) || date.toISOString().slice(0, 7) !== month || !(hours > 0)) {
          skipped++;
          return;
        }
        const raw = cleanNi(String(val(col["n.i. number"]!) ?? ""));
        const ni = /^[A-Z]{2}\d{6}[A-D]$/.test(raw) ? raw : "";
        const key = guardKey(ni, name);
        const g = map.get(key) ?? { key, ni, name, days: {}, alloc: [], ref: 0, mode: "" as const };
        const d = String(date.getUTCDate());
        const days = fresh.get(key) ?? {};
        days[d] = r2((days[d] ?? 0) + hours);
        fresh.set(key, days);
        dates.add(d);
        map.set(key, g);
        found.add(tab);
      });
    }
  }
  if (found.size < 2)
    throw new Error("Select both RSS and ESS for this month. Tabs must be named RSS and ESS.");
  // Uploaded dates are replaced; other dates (earlier weeks) stay as they were.
  for (const [key, g] of map) {
    const kept = Object.entries(g.days).filter(([d]) => !dates.has(d));
    g.days = { ...Object.fromEntries(kept), ...fresh.get(key) };
  }
  const guards = mergeByNi([...map.values()])
    .filter((g) => Object.keys(g.days).length)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { guards, skipped };
}
