// Shared helpers for the Business Flow source adapters (lib/flow/sources/*). Pure, no I/O except readSheetTab.
// Every adapter reads its source read-only; nothing here writes to a sheet, the ERP or a mailbox.
import { batchGet } from "../../sheets/client.ts";

/** Trimmed text, or null for blank / undefined. */
export function text(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
}

/** A number (commas allowed), or null for blank / not a number. */
export function num(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = text(v)?.replace(/,/g, "");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** A whole number, or null. */
export function int(v: unknown): number | null {
  const n = num(v);
  return n !== null && Number.isInteger(n) ? n : null;
}

/** The ERP writes "0" (and sometimes "NA") for an empty document number. */
export function docNo(v: unknown): string | null {
  const s = text(v)?.toUpperCase() ?? null;
  return s && s !== "0" && s !== "NA" && s !== "-" ? s : null;
}

const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");

/**
 * A day as yyyy-mm-dd, from any form the sources use: a Sheets serial day (46325), "21-dec-2018" / "21-DEC-18",
 * "2025-01-07 00:00:00", "2025-01-07", "07.01.2025" / "07-01-2025" / "07/01/2025" (day first). Anything else → null.
 * ISO timestamps with a time zone are read with istDay instead.
 */
export function isoDay(v: unknown): string | null {
  if (typeof v === "number") {
    if (!(v > 20000 && v < 80000)) return null;
    return new Date(Date.UTC(1899, 11, 30 + Math.floor(v))).toISOString().slice(0, 10);
  }
  const s = text(v)?.toLowerCase();
  if (!s) return null;
  let m = /^(\d{1,2})-([a-z]{3})-(\d{2}|\d{4})$/.exec(s);
  if (m && MON.includes(m[2])) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${pad(MON.indexOf(m[2]) + 1)}-${pad(+m[1])}`;
  m = /^(\d{4})-(\d{2})-(\d{2})(?:[ t]\d{2}:\d{2}(?::\d{2})?)?$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(s);
  if (m && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31) return `${m[3]}-${pad(+m[2])}-${pad(+m[1])}`;
  if (/^\d+(\.\d+)?$/.test(s)) return isoDay(Number(s));
  return null;
}

/** An ISO timestamp (e.g. "2026-03-31T18:30:00.000Z", an Indian midnight stored in UTC) as the Indian calendar day. */
export function istDay(v: unknown): string | null {
  const s = text(v);
  if (!s) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return isoDay(s);
  return new Date(t + 330 * 60_000).toISOString().slice(0, 10);
}

/** A sheet tab read by header NAME (columns may move). `get(row, "VRNO")` is undefined when the column is missing. */
export function byHeader(values: unknown[][]) {
  const [head = [], ...rows] = values;
  const at = new Map(head.map((h, i) => [String(h ?? "").trim().toUpperCase(), i]));
  return {
    rows,
    has: (name: string) => at.has(name.toUpperCase()),
    get: (row: unknown[], name: string): unknown => {
      const i = at.get(name.toUpperCase());
      return i === undefined ? undefined : row[i];
    },
  };
}

/** Throws when a tab lacks a column the parser needs, so a renamed column is a loud failure, not silent nulls. */
export function requireColumns(values: unknown[][], tab: string, names: string[]) {
  const t = byHeader(values);
  const missing = names.filter((n) => !t.has(n));
  if (missing.length) throw new Error(`${tab}: column(s) not found: ${missing.join(", ")}`);
  return t;
}

/** Column letter for a 1-based column number (27 → AA). */
export function colLetter(n: number): string {
  let s = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/**
 * A whole tab, header first, read in row chunks (one batchGet per chunk) so a 90,000-row tab does not need one
 * oversized response. Stops at the first chunk that comes back short.
 */
export async function readSheetTab(spreadsheetId: string, tab: string, columns: number, chunk = 25_000): Promise<unknown[][]> {
  const last = colLetter(columns);
  const q = `'${tab.replace(/'/g, "''")}'`;
  const out: unknown[][] = [];
  for (let start = 1; ; start += chunk) {
    const [rows] = await batchGet(spreadsheetId, [`${q}!A${start}:${last}${start + chunk - 1}`]);
    out.push(...rows);
    if (rows.length < chunk) return out;
  }
}

/** Keeps @laserpowerinfra.com addresses; any other sender becomes "external" (personal addresses are never kept). */
export function companySender(from: unknown): string | null {
  const s = text(from);
  if (!s) return null;
  const m = /[A-Za-z0-9._%+-]+@laserpowerinfra\.com/i.exec(s);
  return m ? m[0].toLowerCase() : "external";
}

/** Products this business flow covers: cables and conductors of Laser. GMD, Ceebuild, UIC and Dailmer are never read in. */
export const OTHER_BUSINESS = /\b(GMD|CEEBUILD|CEE ?BUILD|UIC|DAIL?MER|GMDALUI)\b/i;
