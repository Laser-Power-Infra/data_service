// Bobbin Status: the daily bobbin count (A:E) and the bobbins owned (G:L) of "Spooling Production Log" › Bobbin Status
// (documentation.md, sources `bobstatus` and `owned`). Read-only towards the sheet. The dashboard's bobbin pool reads
// the latest count date and the owned number in force.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { batchGet } from "../sheets/client.ts";
import { SPOOLING_LOG } from "./bobbin-log.ts";

export const STATUS_RANGES = ["'Bobbin Status'!A2:E1000", "'Bobbin Status'!G2:L20"] as const;

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const int = (v: unknown) => {
  const s = text(v).replace(/,/g, "");
  return s === "" || !Number.isFinite(Number(s)) ? null : Math.round(Number(s));
};
/** A Sheets serial day, or a typed 07-12-2026 / 07/12/2026 / 2026-12-07. */
export function sheetDay(v: unknown): Date | null {
  if (typeof v === "number" && v > 30000 && v < 80000) return new Date(Date.UTC(1899, 11, 30 + Math.floor(v)));
  const s = text(v);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) return new Date(Date.UTC(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2] - 1, +m[1]));
  return null;
}

export type StatusRow = { date: Date; state: string; item: string; count: number };

/** A Sl, B bobbin status, C item, D no. of bobbins, E date. Rows without a date (not yet dated by n8n) or a count are skipped; repeats add up. */
export function parseBobbinStatus(rows: unknown[][]): StatusRow[] {
  const out = new Map<string, StatusRow>();
  for (const r of rows) {
    const date = sheetDay(r[4]);
    const state = text(r[1]);
    const count = int(r[3]);
    if (!date || !state || count === null || /bobbin\s*status/i.test(state)) continue;
    const item = text(r[2]);
    const k = `${date.toISOString()}|${state.toLowerCase()}|${item}`;
    const was = out.get(k);
    if (was) was.count += count;
    else out.set(k, { date, state, item, count });
  }
  return [...out.values()];
}

/** G date, H total counted, I owned, J difference; K owned-from date, L bobbins owned. */
export function parseOwned(rows: unknown[][]) {
  const checks = new Map<string, { date: Date; totalCounted: number | null; owned: number | null; difference: number | null }>();
  const owned = new Map<string, { fromDate: Date; owned: number }>();
  for (const r of rows) {
    const d = sheetDay(r[0]);
    if (d) checks.set(d.toISOString(), { date: d, totalCounted: int(r[1]), owned: int(r[2]), difference: int(r[3]) });
    const from = sheetDay(r[4]);
    const n = int(r[5]);
    if (from && n !== null) owned.set(from.toISOString(), { fromDate: from, owned: n });
  }
  return { checks: [...checks.values()], owned: [...owned.values()] };
}

/** Counts: the dates read are replaced, older dates kept. Owned and the count check: replaced as a whole. */
export async function syncBobbinStatus(db: PrismaClient, read: () => Promise<unknown[][][]> = () => batchGet(SPOOLING_LOG.id, [...STATUS_RANGES])) {
  const [statusGrid, ownedGrid] = await read();
  const status = parseBobbinStatus(statusGrid ?? []);
  const { checks, owned } = parseOwned(ownedGrid ?? []);
  if (!status.length && !owned.length) throw new Error(`"${SPOOLING_LOG.name}" › Bobbin Status came back empty; kept the last copy`);
  const dates = [...new Set(status.map((s) => s.date.toISOString()))].map((d) => new Date(d));
  await db.$transaction(async (tx) => {
    if (status.length) {
      await tx.bobbinStatus.deleteMany({ where: { date: { in: dates } } });
      await tx.bobbinStatus.createMany({ data: status });
    }
    if (owned.length) {
      await tx.bobbinsOwned.deleteMany();
      await tx.bobbinsOwned.createMany({ data: owned });
    }
    if (checks.length) {
      await tx.bobbinCountCheck.deleteMany();
      await tx.bobbinCountCheck.createMany({ data: checks });
    }
  });
  return { statusRows: status.length, days: dates.length, owned: owned.length, checks: checks.length };
}
