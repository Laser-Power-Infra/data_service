// Loads for the freight auction: the pending requisitions of the truck requirement sheet, read from the app's own copy
// (sheet_snapshot TRUCK_REQ, refreshed by "Refresh and sync") with the same reader as the Planning page.
import { createHash } from "node:crypto";
import { db } from "../db.ts";
import { requisitions, type Requisition } from "../tender/logistics.ts";
import { audit, inTx, lockLoad } from "./core.ts";
import { COMPANY_CODES, FO_DAYS } from "./rules.ts";

const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const codeOf = (reqNo: string) => reqNo.toUpperCase().split("-")[0];

/** One requisition as a load. Trucks "2 NOS" reads 2; blank or unreadable = 1. */
export function toLoad(r: Requisition) {
  return {
    reqNo: r.reqNo.toUpperCase(), company: squash(r.company), companyCode: codeOf(r.reqNo), party: squash(r.party), loading: squash(r.loading), unloading: squash(r.unloading),
    unloadingAddress: squash(r.unloadingAddress), item: squash(r.items), truckType: squash(r.truckType), trucksNeeded: Math.max(1, Math.min(99, parseInt(r.trucks, 10) || 1)),
    weightMt: squash(r.weightMt), drums: squash(r.drums), drumType: squash(r.drumType), dalaLength: squash(r.dalaLengthFt), requiredDate: squash(r.reqDateText), diNos: r.diNos.join(", "),
  };
}
export type SheetLoad = ReturnType<typeof toLoad>;

/** Pending and without an FO, our companies only, each requisition once. */
export function openLoads(reqs: Requisition[]): SheetLoad[] {
  const out = new Map<string, SheetLoad>();
  for (const r of reqs) {
    const key = r.reqNo.toUpperCase();
    if (r.status === "PENDING" && !r.fo && COMPANY_CODES.includes(codeOf(key)) && !out.has(key)) out.set(key, toLoad(r));
  }
  return [...out.values()];
}

/** Pending requisitions needed from `since` (YYYY-MM-DD) on whose FO is already made: listed, never auctioned (user, 17-Dec-26). */
export const withFo = (reqs: Requisition[], since: string): SheetLoad[] =>
  openLoads(reqs.filter((r) => r.fo && r.reqDate && r.reqDate >= since).map((r) => ({ ...r, fo: "" })));

export async function applyLoads(rows: SheetLoad[], made: SheetLoad[] = []) {
  const known = new Map((await db.fdLoad.findMany({ select: { id: true, reqNo: true, sheetHash: true, stage: true, closedInSheet: true } })).map((l) => [l.reqNo, l]));
  let added = 0;
  for (const row of rows) {
    const sheetHash = createHash("sha256").update(JSON.stringify(row)).digest("hex");
    const old = known.get(row.reqNo);
    // skipDuplicates: two readers may open the page at the same moment
    if (!old) added += (await db.fdLoad.createMany({ data: [{ ...row, sheetHash }], skipDuplicates: true })).count;
    else if (old.sheetHash !== sheetHash || (old.closedInSheet && old.stage === "NEW"))
      await inTx(async (tx) => {
        await lockLoad(tx, old.id);
        const now = await tx.fdLoad.findUniqueOrThrow({ where: { id: old.id } });
        // Once an auction has started the load keeps the details transporters are bidding on; staff see a notice.
        if (now.stage === "NEW") await tx.fdLoad.update({ where: { id: old.id }, data: { ...row, sheetHash, closedInSheet: false } });
        else if (now.sheetHash !== sheetHash) await tx.fdLoad.update({ where: { id: old.id }, data: { sheetHash, sheetChanged: true } });
      });
  }
  const listed = made.filter((r) => !known.has(r.reqNo) && !rows.some((x) => x.reqNo === r.reqNo));
  if (listed.length) await db.fdLoad.createMany({ data: listed.map((r) => ({ ...r, sheetHash: "", closedInSheet: true })), skipDuplicates: true });
  const present = new Set(rows.map((r) => r.reqNo));
  const gone = [...known.values()].filter((l) => l.stage === "NEW" && !l.closedInSheet && !present.has(l.reqNo)).map((l) => l.id);
  if (gone.length) await db.fdLoad.updateMany({ where: { id: { in: gone }, stage: "NEW" }, data: { closedInSheet: true } });
  if (added) await audit(db, "system", "SHEET_SYNC", "", `${added} new loads`);
  return { added, closed: gone.length };
}

/** Brings the loads up to the sheet copy. An empty copy changes nothing: it means the sheet was not read, not that all is done. */
export async function syncLoads() {
  const like = COMPANY_CODES.map((c) => `${c.replace("_", "\\_")}-%`);
  const merge = await db.$queryRaw<{ data: Record<string, string> }[]>`
    SELECT data FROM sheet_snapshot WHERE sheet_key = 'TRUCK_REQ' AND tab_name = 'MERGE ALL REQUIREMENT'
      AND upper(btrim(data->>'REQ NO')) LIKE ANY(${like}) ORDER BY row_no`;
  if (!merge.length) return null;
  const reqNos = merge.map((r) => r.data["REQ NO"].trim());
  const fo = await db.$queryRaw<{ data: Record<string, string> }[]>`
    SELECT data FROM sheet_snapshot WHERE sheet_key = 'TRUCK_REQ' AND tab_name = 'REQ VS FREIGHT ORDER'
      AND btrim(data->>'b') = ANY(${reqNos}) ORDER BY row_no`;
  const reqs = requisitions(merge.map((r) => r.data), fo.map((r) => r.data));
  const since = new Date(Date.now() + 5.5 * 3600_000 - FO_DAYS * 86400_000).toISOString().slice(0, 10); // India's date
  return applyLoads(openLoads(reqs), withFo(reqs, since));
}
