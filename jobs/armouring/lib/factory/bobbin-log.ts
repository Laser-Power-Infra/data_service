// The Bobbin Log: each bobbin wound on the GI opening (spooling) machines, from the "Spooling Production Log" Google
// Sheet, tab "Bobbin Log" (documentation.md, source `bobbinlog`). Read-only towards the sheet. Steel to bobbin finds
// each bobbin's lot here.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { batchGet } from "../sheets/client.ts";

export const SPOOLING_LOG = { id: "1Kog4-rI6ACEiLiw9lzMOhVfg5s1SGmUz516LjYLSkp0", name: "Spooling Production Log", range: "'Bobbin Log'!A2:N" } as const;

export type BobbinRow = { date: Date; shift: string; bobbinNo: string; offTime: string; spoolingMachine: string | null; operator: string | null; lotNo: string | null; item: string | null; turns: number | null; lengthM: number | null; weightKg: number | null };

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const num = (v: unknown) => {
  const s = text(v).replace(/,/g, "");
  return s === "" || !Number.isFinite(Number(s)) ? null : Number(s);
};
/** A Sheets serial day, or a typed 07-12-2026 / 07/12/2026 / 2026-12-07. */
function day(v: unknown): Date | null {
  if (typeof v === "number" && v > 30000 && v < 80000) return new Date(Date.UTC(1899, 11, 30 + Math.floor(v)));
  const s = text(v);
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (m) return new Date(Date.UTC(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2] - 1, +m[1]));
  return null;
}
/** Off time as HH:MM: a Sheets time fraction (or date-time serial), or typed "14:05" / "2:05 PM". */
function time(v: unknown): string {
  if (typeof v === "number") {
    const mins = Math.round((v - Math.floor(v)) * 24 * 60) % (24 * 60);
    return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
  }
  const m = text(v).match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?\s*(AM|PM)?$/i);
  if (!m) return text(v);
  let h = +m[1];
  if (m[3]?.toUpperCase() === "PM" && h < 12) h += 12;
  if (m[3]?.toUpperCase() === "AM" && h === 12) h = 0;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}
/** "FREE LOT", "Not applicable" and blanks are no lot. */
const lot = (v: unknown) => {
  const s = text(v);
  return !s || /^(free\s*lot|not\s*applicable|n\/?a|-)$/i.test(s) ? null : s;
};

/**
 * Columns: A date, B shift, C spooling machine, D operator, E off time, F bobbin no., G lot no., H item, I rotations,
 * J length m, K remarks, L item if no lot, M weight kg, N shift code. Rows without a date or bobbin no. are skipped;
 * a repeated (date, shift, bobbin, off time) keeps its last row.
 */
export function parseBobbinLog(rows: unknown[][]): BobbinRow[] {
  const out = new Map<string, BobbinRow>();
  for (const r of rows) {
    const date = day(r[0]);
    const bobbinNo = text(r[5]).toUpperCase();
    if (!date || !bobbinNo) continue;
    const row: BobbinRow = {
      date,
      shift: text(r[1]) || text(r[13]) || "-",
      bobbinNo,
      offTime: time(r[4]) || "-",
      spoolingMachine: text(r[2]) || null,
      operator: text(r[3]) || null,
      lotNo: lot(r[6]),
      item: text(r[7]) || text(r[11]) || null,
      turns: num(r[8]) === null ? null : Math.round(num(r[8])!),
      lengthM: num(r[9]),
      weightKg: num(r[12]),
    };
    out.set(`${date.toISOString()}|${row.shift}|${bobbinNo}|${row.offTime}`, row);
  }
  return [...out.values()];
}

/** Copies the sheet into bobbin_log: rows from the earliest date read onwards are replaced; older rows are kept. */
export async function syncBobbinLog(db: PrismaClient, read: () => Promise<unknown[][]> = async () => (await batchGet(SPOOLING_LOG.id, [SPOOLING_LOG.range]))[0]) {
  const rows = parseBobbinLog(await read());
  if (!rows.length) throw new Error(`"${SPOOLING_LOG.name}" › Bobbin Log came back empty; kept the last copy`);
  const from = rows.reduce((a, r) => (r.date < a ? r.date : a), rows[0].date);
  await db.$transaction(
    async (tx) => {
      await tx.bobbinLog.deleteMany({ where: { date: { gte: from } } });
      await tx.bobbinLog.createMany({ data: rows, skipDuplicates: true });
    },
    { timeout: 60_000 },
  );
  return { rows: rows.length, withLot: rows.filter((r) => r.lotNo).length, from: from.toISOString().slice(0, 10) };
}
