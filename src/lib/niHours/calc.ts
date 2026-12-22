export type Guard = {
  key: string;
  ni: string;
  name: string;
  days: Record<string, number>; // day of month -> RSS + ESS schedule hours
  alloc: number[]; // NI hours per week
  ref: number;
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

/** Reads the RSS and ESS tabs of the chosen file(s); keeps NI entries already made. */
export async function readSheets(files: File[], month: string, old: Guard[]) {
  const ExcelJS = (await import("exceljs")).default;
  const map = new Map<string, Guard>(old.map((g) => [g.key, { ...g, days: {} }]));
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
          if (head["n.i. number"] && head["date"] && head["schedule hours"]) col = head;
          return;
        }
        const date = val(col["date"]!);
        const hours = Number(val(col["schedule hours"]!));
        const name = String(val(col["officer"] ?? 0) ?? "").trim();
        if (!(date instanceof Date) || date.toISOString().slice(0, 7) !== month || !(hours > 0)) {
          skipped++;
          return;
        }
        const raw = cleanNi(String(val(col["n.i. number"]!) ?? ""));
        const ni = /^[A-Z]{2}\d{6}[A-D]$/.test(raw) ? raw : "";
        const key = ni || `name:${name.toUpperCase()}`;
        const g = map.get(key) ?? { key, ni, name, days: {}, alloc: [], ref: 0, mode: "" as const };
        const d = String(date.getUTCDate());
        g.days[d] = r2((g.days[d] ?? 0) + hours);
        map.set(key, g);
        found.add(tab);
      });
    }
  }
  if (found.size < 2)
    throw new Error("Select both RSS and ESS for this month. Tabs must be named RSS and ESS.");
  const guards = [...map.values()]
    .filter((g) => Object.keys(g.days).length)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { guards, skipped };
}
