// Embossing check on the inspection card (MD 09-Dec-26, E): the inspector checks on every cable that the embossing is as
// required. Required embossing comes from the GTP attached to each item in the SFG dashboard (/bal-mc-docs, doc type GTP),
// read into the "KGP GTP Embossing Register" sheet: production order → contract + FG item code → GTP → embossing clause.
// The card prints K (required embossing), L (sequential length marking) and M (other marking); where K is blank, N (status).
import { batchGet } from "../sheets/client.ts";

export const EMBOSS_SHEET = { id: "10B7ynQJ-4mRpC2cn4VXmnFLIXbIoE1NEKhVnJGIvQyo", tab: "Embossing Register", name: "KGP GTP Embossing Register" } as const;

export type Embossing = { required: string; seqMarking: string; other: string; status: string };
/** Stored with the card issue (checks.embossing): the orders of the plan only; problem = the register could not be read. */
export type EmbossingCheck = { source: string; orders: Record<string, Embossing>; missing: string[]; problem?: string };

const t = (v: unknown) => String(v ?? "").trim();

/** Rows of the register (columns A order, K, L, M, N); header and rows without a production order are skipped. */
export function parseEmbossing(grid: unknown[][]): Map<string, Embossing> {
  const out = new Map<string, Embossing>();
  for (const r of grid) {
    const order = t(r[0]).toUpperCase();
    if (!/^P\d{3}Y-\d+$/.test(order) || out.has(order)) continue;
    out.set(order, { required: t(r[10]), seqMarking: t(r[11]), other: t(r[12]), status: t(r[13]) });
  }
  return out;
}

export async function readEmbossing(): Promise<Map<string, Embossing>> {
  const [grid] = await batchGet(EMBOSS_SHEET.id, [`'${EMBOSS_SHEET.tab}'!A:Q`]);
  return parseEmbossing(grid ?? []);
}

/** The register's lines for the orders on the card. */
export function embossingFor(orders: string[], reg: Map<string, Embossing>): EmbossingCheck {
  const list = [...new Set(orders)].sort();
  return {
    source: `${EMBOSS_SHEET.name} · ${EMBOSS_SHEET.tab}`,
    orders: Object.fromEntries(list.flatMap((o) => (reg.has(o) ? [[o, reg.get(o)!]] : []))),
    missing: list.filter((o) => !reg.has(o)),
  };
}

/** What the inspection card prints for one order: K · L · M, or the status where K is blank. */
export function embossingText(e: Embossing | undefined): string {
  if (!e) return "Not in the GTP Embossing Register";
  if (!e.required) return `Required embossing not filled · status: ${e.status || "–"}`;
  return [e.required, e.seqMarking && `Sequential length marking: ${e.seqMarking}`, e.other && `Other marking: ${e.other}`].filter(Boolean).join(" · ");
}
