// Cached reads for the pages. The data only changes through a sync, a dashboard decision or an MCP tool, and every
// one of those clears the tag, so pages read the database once per change instead of on every view.
// 'use cache: remote' keeps one copy shared by every server instance (in-memory would miss on each new instance).
import { cacheLife, cacheTag, refresh, revalidateTag, updateTag } from "next/cache";
import { dbFor } from "@/lib/db";
import type { PlantId } from "@/lib/plants";
import { SFG_PICK_DAYS } from "@/lib/cards/snapshot";
import { getCard1Extras, getCardPlan, getDrums, getIssues, getLabour } from "@/lib/cards/data";
import { getCards5 } from "@/lib/cards/v5/data";
import { loadSupplyInput } from "@/lib/cards/v5/supply3";
import { isStock } from "@/lib/club/insight";
import { loadClub, plantToday, prevEtas } from "@/lib/club/load";
import { loadDiGap } from "@/lib/mail/mc-data";

const TAG = "db";

/** Call first inside every cached read: tagged for clearing, and never older than 30 minutes. */
export function life() {
  cacheTag(TAG);
  cacheLife({ stale: 60, revalidate: 1500, expire: 1800 });
}

/** Server actions, after a write: drop the cached reads and re-render the page with fresh data. */
export function changed() {
  updateTag(TAG);
  refresh();
}

/** Route handlers (sync job, MCP), after a write: the next page view reads fresh data. */
export const changedOutside = () => revalidateTag(TAG, { expire: 0 });

/** Everything the Club & Run views need, plus yesterday's FG dates for the "moved" column. */
export async function clubData(plant: PlantId) {
  "use cache: remote";
  life();
  const db = dbFor(plant);
  const [club, prev] = await Promise.all([loadClub(db), prevEtas(db, plantToday())]);
  return { ...club, prev };
}

/** The SFG data stored in the last 2 days (SFG_PICK_DAYS), newest first: the times a new card version can be planned from. */
export async function cachedSnapshots(plant: PlantId) {
  "use cache: remote";
  life();
  const since = new Date(Date.now() - SFG_PICK_DAYS * 86_400_000);
  const rows = await dbFor(plant).sourceSnapshot.findMany({ where: { lastSeenAt: { gte: since } }, select: { id: true, takenAt: true, lastSeenAt: true, sfgPulledAt: true }, orderBy: { takenAt: "desc" } });
  return rows.map((r) => ({ id: r.id, takenAt: r.takenAt.toISOString(), lastSeenAt: r.lastSeenAt.toISOString(), sfgPulledAt: r.sfgPulledAt }));
}

/** Orders waiting for the MD's decision: in no lot, not held, not given from stock, with work left at Kharagpur. */
export async function inboxCount(plant: PlantId) {
  "use cache: remote";
  life();
  const db = dbFor(plant);
  const open = await db.kgpOrder.findMany({ where: { lotNo: null, onHold: false, NOT: { pendingFrom: "Done" } }, select: { supplyFrom: true } });
  return open.filter((o) => !isStock(o)).length;
}

export async function cachedIssues(plant: PlantId) {
  "use cache: remote";
  life();
  const db = dbFor(plant);
  return getIssues(db);
}

export async function cachedCardPlan(plant: PlantId, issueId: number) {
  "use cache: remote";
  life();
  const db = dbFor(plant);
  return getCardPlan(db, issueId);
}

export async function cachedCard1Extras(plant: PlantId, issueId: number, rulesVersion: number | null) {
  "use cache: remote";
  life();
  const db = dbFor(plant);
  return getCard1Extras(db, issueId, rulesVersion);
}

export async function cachedDrums(plant: PlantId, issueId: number) {
  "use cache: remote";
  life();
  const db = dbFor(plant);
  return getDrums(db, issueId);
}

export async function cachedLabour(plant: PlantId, issueId: number) {
  "use cache: remote";
  life();
  const db = dbFor(plant);
  return getLabour(db, issueId);
}

/** One issue as the 8 cards read it (guides v1, 26-Nov-26). */
export async function cachedCards5(plant: PlantId, issueId: number) {
  "use cache: remote";
  life();
  const db = dbFor(plant);
  return getCards5(db, issueId);
}

/** Raw material stock and BOM of one issue, as the RM supply plan and justification cards read them (Card No. 3 layout). */
export async function cachedSupply(plant: PlantId, issueId: number) {
  "use cache: remote";
  life();
  const db = dbFor(plant);
  return loadSupplyInput(db, issueId);
}

/** Inspections with DI pending that no DI mail asked for, as rows of the factory-di-not-requested table. */
export async function cachedDiNotRequested(plant: PlantId) {
  "use cache: remote";
  life();
  const { notRequested } = await loadDiGap(dbFor(plant));
  return notRequested.map((p) => ({
    inspectionNo: p.inspectionNo,
    date: p.inspectionDate ? p.inspectionDate.toISOString().slice(0, 10) : null,
    offerNo: p.offerNo,
    mcNo: p.mcNo,
    contractNo: p.contractNo,
    itemCode: p.itemCode,
    qty: p.qtyDiPending,
  }));
}

/** Poly Park wire / strip count per armoured cable item (the dg-strip-wire table). */
export async function cachedPpCounts(plant: PlantId) {
  "use cache: remote";
  life();
  const { ppCounts } = await import("@/lib/club/load");
  return ppCounts(dbFor(plant));
}

/** Dhulagori capacity change log: every machine confirmation and rule-input change (the dg-capacity-log table). */
export async function cachedDgCapacityLog() {
  "use cache: remote";
  life();
  const { db } = await import("@/lib/db");
  return Promise.all([db.dgMachineConfirm.findMany({ orderBy: { at: "desc" } }), db.dgCapacitySetting.findMany({ orderBy: { at: "desc" } })]);
}

// --- offers (factory/offers tables) ---
/** The five offer lists of /factory/offers, from one offer plan; `live` = ready dates from the current Club & Run plan. */
export async function cachedOfferRows(plant: PlantId, live: boolean) {
  "use cache: remote";
  life();
  const [{ loadOfferPlan }, { offerRows }] = await Promise.all([import("@/lib/sales/data"), import("@/lib/tables/defs-offers")]);
  return offerRows(await loadOfferPlan(dbFor(plant), live));
}

// factory-b tables (anchor: cachedFactoryB)
/** Rows of one factory-b build group (lib/tables/defs-factory-b.ts) for a plant and scope key, by table name. */
export async function cachedFactoryB(plant: PlantId, group: string, key: string) {
  "use cache: remote";
  life();
  const { FACTORY_B_BUILD } = await import("@/lib/tables/defs-factory-b");
  return FACTORY_B_BUILD[group]?.(plant, key) ?? {};
}
