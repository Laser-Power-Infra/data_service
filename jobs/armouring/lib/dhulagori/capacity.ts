// Capacity estimate per machine from the last months of ERP production (MD's mail, point 4).

/** What "normal" means: the MD picks one (mail of 02-Dec-26, point 3). */
export const BASES = ["average", "median", "best"] as const;
export type Basis = (typeof BASES)[number];
export const BASIS_LABEL: Record<Basis, string> = { average: "average", median: "median", best: "best day" };
/** The rule inputs until the MD changes them in the app: 6-month window, under 20 working days = not enough data, normal = median. */
export const DEFAULTS: { months: number; minDays: number; basis: Basis } = { months: 6, minDays: 20, basis: "median" };
/** A run of more than this many calendar days with no production is a long shutdown. shortcut: our call, MD may change it. */
export const SHUTDOWN_DAYS = 7;

export type DayQty = { day: string; qty: number }; // day = YYYY-MM-DD
export type Shutdown = { from: string; to: string; days: number };
export type Capacity = {
  workingDays: number;
  total: number;
  average: number | null; // per working day
  best: { day: string; qty: number } | null;
  median: number | null; // "normal figure"
  shutdowns: Shutdown[];
  enough: boolean;
};

const DAY = 86_400_000;
const toMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** YYYY-MM-DD `months` calendar months before `end` (the day after, so the window is that long). */
export function windowStart(end: string, months = DEFAULTS.months) {
  const d = new Date(`${end}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return toDay(d.getTime() + DAY);
}

export function median(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** `rows` may hold several rows a day (items); a working day is a day with output > 0 inside [from, to]. */
export function capacity(rows: DayQty[], from: string, to: string, minDays = DEFAULTS.minDays): Capacity {
  const byDay = new Map<string, number>();
  for (const r of rows) if (r.day >= from && r.day <= to) byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.qty);
  const days = [...byDay].filter(([, q]) => q > 0).sort(([a], [b]) => a.localeCompare(b));
  const qtys = days.map(([, q]) => q);
  const total = qtys.reduce((a, b) => a + b, 0);

  // Gaps between working days, and before the first / after the last inside the window.
  const shutdowns: Shutdown[] = [];
  const edges = [toMs(from) - DAY, ...days.map(([d]) => toMs(d)), toMs(to) + DAY];
  for (let i = 1; i < edges.length; i++) {
    const gap = (edges[i] - edges[i - 1]) / DAY - 1;
    if (gap > SHUTDOWN_DAYS) shutdowns.push({ from: toDay(edges[i - 1] + DAY), to: toDay(edges[i] - DAY), days: gap });
  }

  const best = days.reduce<{ day: string; qty: number } | null>((b, [day, qty]) => (!b || qty > b.qty ? { day, qty } : b), null);
  return {
    workingDays: days.length,
    total,
    average: days.length ? total / days.length : null,
    best,
    median: median(qtys),
    shutdowns,
    enough: days.length >= minDays,
  };
}

/** The "normal" figure on the chosen basis. */
export const normalOf = (c: Capacity, basis: Basis) => (basis === "best" ? (c.best?.qty ?? null) : c[basis]);

/** How the MD's figure was given (dhulagori_machine_confirms.basis), as shown beside it. */
export const MD_BADGE: Record<string, string> = { normal: "MD confirmed: normal", best: "MD confirmed: best day", custom: "MD value", entered: "MD entered" };
