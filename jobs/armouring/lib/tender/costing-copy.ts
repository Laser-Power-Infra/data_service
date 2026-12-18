// npm run costing:copy – each docket's costing attachment link and parsed costing values, from laser-tender's "SmartsheetTender"
// into ours, by docket number. Only what is empty here is filled ("" and "-" count as empty, as laser-tender's own checks:
// scripts/pushCostingToQueue.mjs:62, scripts/scanCostingFiles.mjs:138); a value we hold is never replaced, so it can be run again.
import type { Db } from "./sql.ts";

const TEXT = ["attachmentUrl", "cvaValue", "proposedErpItemName", "proposedQty", "priceBasis"] as const;
const PRICES = ["aluminiumPrice", "aluminiumAlloyPrice", "copperTapePrice", "extrudedSemiconductivePrice", "htXlpePrice", "pvcTypeSt2Price", "galvanisedSteelFlatStripPrice", "fillerPrice"] as const;
const COLUMNS = [...TEXT, ...PRICES];

export type CostingRow = { docketNumber: string } & { [K in (typeof TEXT)[number]]: string | null } & { [K in (typeof PRICES)[number]]: number | null };
type Patch = Partial<Omit<CostingRow, "docketNumber">>;

const empty = (v: string | number | null | undefined) => v === null || v === undefined || (typeof v === "string" && ["", "-"].includes(v.trim()));

/** Pure: what `there` (laser-tender) adds to `here` (ours), and whether a field both hold differs (ours is kept). */
export function costingPatch(here: CostingRow, there: CostingRow): { patch: Patch; differs: boolean } {
  const patch: Record<string, string | number> = {};
  let differs = false;
  for (const c of COLUMNS) {
    const ours = here[c], theirs = there[c];
    if (empty(theirs)) continue;
    if (empty(ours)) patch[c] = theirs as string | number;
    else if (String(ours).trim() !== String(theirs).trim()) differs = true;
  }
  return { patch: patch as Patch, differs };
}

export interface CostingCopyResult { source: number; here: number; matched: number; notHere: number; linksAdded: number; parsedAdded: number; differing: number; dryRun: boolean }

const SELECT = `SELECT btrim("docketNumber") AS "docketNumber", ${COLUMNS.map((c) => `"${c}"`).join(", ")} FROM "SmartsheetTender" WHERE btrim(coalesce("docketNumber", '')) <> ''`;

/** `src` = laser-tender (only read), `dst` = ours. Dockets are matched on the docket number as stored (both come from the same Smartsheet column). */
export async function copyCosting(src: Db, dst: Db, dryRun = false): Promise<CostingCopyResult> {
  const theirs = (await src.query(SELECT)).rows as CostingRow[];
  const ours = new Map(((await dst.query(SELECT)).rows as CostingRow[]).map((r) => [r.docketNumber, r]));
  const res: CostingCopyResult = { source: theirs.length, here: ours.size, matched: 0, notHere: 0, linksAdded: 0, parsedAdded: 0, differing: 0, dryRun };
  const changes: (Patch & { docketNumber: string })[] = [];
  for (const there of theirs) {
    const here = ours.get(there.docketNumber);
    if (!here) { res.notHere++; continue; }
    res.matched++;
    const { patch, differs } = costingPatch(here, there);
    if (differs) res.differing++;
    const keys = Object.keys(patch);
    if (!keys.length) continue;
    if ("attachmentUrl" in patch) res.linksAdded++;
    if (keys.some((k) => k !== "attachmentUrl")) res.parsedAdded++;
    changes.push({ docketNumber: there.docketNumber, ...patch });
  }
  if (!dryRun) {
    // A key missing from a change is null in the recordset: coalesce keeps ours.
    const types = COLUMNS.map((c) => `"${c}" ${(PRICES as readonly string[]).includes(c) ? "float8" : "text"}`).join(", ");
    for (let i = 0; i < changes.length; i += 1000) {
      await dst.query(
        `UPDATE "SmartsheetTender" t SET ${COLUMNS.map((c) => `"${c}" = coalesce(x."${c}", t."${c}")`).join(", ")}, "lastSyncedAt" = now(), "updatedAt" = now()
           FROM jsonb_to_recordset($1::jsonb) AS x("docketNumber" text, ${types}) WHERE btrim(t."docketNumber") = x."docketNumber"`,
        [JSON.stringify(changes.slice(i, i + 1000))],
      );
    }
  }
  return res;
}
