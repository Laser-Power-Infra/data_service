// The enquiry list's inline edits, ported from laser-tender (retired): its actions/tenders.ts update* actions and
// services/databaseSmartsheetService.js:212-430. Same rules, same writes to "SmartsheetTender" (lastSyncedAt set as there);
// each change also gets an audit_log row (laser-tender lib/enquiryWrite.ts:61 shape) with our signed-in user as actor.
import { after } from "next/server";
import type { Prisma, PrismaClient } from "../generated/prisma/client.ts";
import type { Db as SqlDb } from "./sql.ts";

type Db = Pick<PrismaClient, "smartsheetTender" | "auditLog" | "$transaction">;
type Tx = Pick<Prisma.TransactionClient, "smartsheetTender" | "auditLog">;

export type EditResult = { success: boolean; error?: string; updatedCount?: number; updatedDocketNumbers?: string[] };

/** The seven fields the list edits, by their SmartsheetTender column. */
export const EDIT_COLUMNS = {
  allocatedTo: "allocatedTo",
  status: "status",
  reverseAuction: "reverseAuctionApplicable",
  contactNo: "contactNo",
  emailId: "emailId",
  emailSubjectLine: "emailSubjectLine",
  lostStillScope: "LostStillScope",
} as const;
export type EditField = keyof typeof EDIT_COLUMNS;
export const isEditField = (s: string): s is EditField => s in EDIT_COLUMNS;

/** Longest free text we store (laser-tender had no cap; this only stops abuse). */
export const MAX_TEXT = 5000;

// laser-tender app/page.tsx:37 splitNames: allocatedTo may hold several names ("PRITIKANA, TASHMITA").
export const splitNames = (val: string | null | undefined): string[] => (val ?? "").split(",").map((n) => n.trim()).filter(Boolean);

export type AssignedCounts = { unallocated: number; people: { name: string; count: number }[] };

/**
 * laser-tender app/page.tsx:846-875 allocatedToCounts, the "Assigned tenders by person" cards: every enquiry counts once for each
 * name in its Allocated To ("A, B" counts for both, names as written), an enquiry with no name is unallocated; most first, then by name.
 * `groups` = enquiries per Allocated To value.
 */
export function assignedCounts(groups: { allocatedTo: string | null; n: number }[]): AssignedCounts {
  const counts = new Map<string, number>();
  let unallocated = 0;
  for (const g of groups) {
    const names = splitNames(g.allocatedTo);
    if (names.length) for (const name of names) counts.set(name, (counts.get(name) ?? 0) + g.n);
    else unallocated += g.n;
  }
  return { unallocated, people: [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)) };
}

/** Over the rows of the Enquiries list (lib/tables/defs-tender.ts tq-enquiries; laser-tender lib/enquiryRead.ts:21-41). */
export async function readAssignedCounts(db: SqlDb): Promise<AssignedCounts> {
  const { rows } = await db.query(
    `SELECT t."allocatedTo" AS "allocatedTo", count(*)::int AS n
       FROM enquiry e LEFT JOIN "SmartsheetTender" t ON t."docketNumber" = btrim(e.docket_no)
      WHERE e.deleted_at IS NULL GROUP BY 1`,
  );
  return assignedCounts(rows);
}

// databaseSmartsheetService.js:403-422: only Lost / Still Scope / null; blank is null.
export function normalizeLostStillScope(value: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  const normalized = value === null || value === undefined || String(value).trim() === "" ? null : String(value).trim();
  if (normalized !== null && normalized !== "Lost" && normalized !== "Still Scope") return { ok: false, error: "Invalid value. Allowed: Lost, Still Scope" };
  return { ok: true, value: normalized };
}

/** Server-side check of one edit's value (laser-tender's UI only ever sent these). null = clear. */
export function checkValue(field: EditField, value: unknown): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value !== null && typeof value !== "string") return { ok: false, error: "Invalid value" };
  if (field === "lostStillScope") return normalizeLostStillScope(value);
  // TenderDetailSheet.tsx:241-250: Reverse Auction is "yes", "no" or cleared.
  if (field === "reverseAuction") return value === null || value === "yes" || value === "no" ? { ok: true, value } : { ok: false, error: "Invalid value. Allowed: yes, no" };
  if (value !== null && value.length > MAX_TEXT) return { ok: false, error: `Too long (over ${MAX_TEXT} characters)` };
  // app/page.tsx:366-431: the page sends `newValue || null`, so "" clears.
  return { ok: true, value: value || null };
}

const audit = (tx: Tx, actor: string, docket: string, changes: Record<string, { old: unknown; new: unknown }>) =>
  tx.auditLog.create({ data: { actor, action: "UPDATE", table_name: "SmartsheetTender", pk: docket, changes: changes as Prisma.InputJsonValue } });

// databaseSmartsheetService.js:220-229: the assignee must already be someone in the Allocated To list.
async function knownAssignee(db: Pick<Db, "smartsheetTender">, assignee: string) {
  const rows = await db.smartsheetTender.findMany({ where: { allocatedTo: { not: null } }, select: { allocatedTo: true }, distinct: ["allocatedTo"] });
  return rows.some((r) => splitNames(r.allocatedTo).includes(assignee));
}

// databaseSmartsheetService.js:212-251 updateSmartsheetTenderAllocatedTo (actions/tenders.ts:148): permanent once set.
export async function updateAllocatedTo(db: Db, actor: string, docketNumber: string, allocatedTo: unknown): Promise<EditResult> {
  const assignee = typeof allocatedTo === "string" ? allocatedTo.trim() : "";
  if (!assignee) return { success: false, error: "An assignee must be selected" };
  if (!(await knownAssignee(db, assignee))) return { success: false, error: "Invalid assignee" };
  const done = await db.$transaction(async (tx) => {
    const before = await tx.smartsheetTender.findUnique({ where: { docketNumber }, select: { allocatedTo: true } });
    const r = await tx.smartsheetTender.updateMany({
      where: { docketNumber, OR: [{ allocatedTo: null }, { allocatedTo: "" }] },
      data: { allocatedTo: assignee, lastSyncedAt: new Date() },
    });
    if (r.count > 0) await audit(tx, actor, docketNumber, { allocatedTo: { old: before?.allocatedTo ?? null, new: assignee } });
    return r.count > 0;
  });
  if (done) return { success: true };
  const existing = await db.smartsheetTender.findUnique({ where: { docketNumber }, select: { allocatedTo: true } });
  if (!existing) return { success: false, error: "Record not found" };
  if (existing.allocatedTo?.trim() === assignee) return { success: true };
  return { success: false, error: "Allocated To is already assigned and cannot be changed" };
}

// databaseSmartsheetService.js:253-296 batchUpdateSmartsheetTenderAllocatedTo: every other unallocated docket of the
// same party goes to the same person (called by the page right after a successful allocation, app/page.tsx:341).
export async function batchUpdateAllocatedTo(db: Db, actor: string, sourceDocketNumber: string, allocatedTo: unknown): Promise<EditResult> {
  const assignee = typeof allocatedTo === "string" ? allocatedTo.trim() : "";
  // actions/tenders.ts:190-192
  if (!sourceDocketNumber || !assignee) return { success: false, error: "A source docket and assignee are required" };
  if (!(await knownAssignee(db, assignee))) return { success: false, error: "Invalid assignee" };
  const source = await db.smartsheetTender.findUnique({ where: { docketNumber: sourceDocketNumber }, select: { partyName: true, allocatedTo: true } });
  if (!source) return { success: false, error: "Source record not found" };
  if (source.allocatedTo?.trim() !== assignee) return { success: false, error: "Source record is not assigned to this assignee" };
  if (!source.partyName) return { success: true, updatedCount: 0, updatedDocketNumbers: [] };
  const updated = await db.$transaction(async (tx) => {
    const rows = await tx.smartsheetTender.updateManyAndReturn({
      where: { partyName: source.partyName, docketNumber: { not: sourceDocketNumber }, OR: [{ allocatedTo: null }, { allocatedTo: "" }] },
      data: { allocatedTo: assignee, lastSyncedAt: new Date() },
      select: { docketNumber: true },
    });
    const dockets = rows.map((r) => r.docketNumber).filter((d): d is string => typeof d === "string");
    if (dockets.length)
      await tx.auditLog.createMany({
        data: dockets.map((pk) => ({ actor, action: "UPDATE", table_name: "SmartsheetTender", pk, changes: { allocatedTo: { old: null, new: assignee, sameParty: sourceDocketNumber } } })),
      });
    return dockets;
  });
  return { success: true, updatedCount: updated.length, updatedDocketNumbers: updated };
}

// databaseSmartsheetService.js:298-430 (actions/tenders.ts:162-262): Status, Reverse Auction, Contact No, Email Id, Email Subject Line, Lost / Still Scope.
// All the same: the record must exist, then the one column is written with lastSyncedAt.
export async function updateField(db: Db, actor: string, docketNumber: string, field: Exclude<EditField, "allocatedTo">, value: unknown): Promise<EditResult> {
  const checked = checkValue(field, value);
  if (!checked.ok) return { success: false, error: checked.error };
  const column = EDIT_COLUMNS[field];
  return db.$transaction(async (tx) => {
    const existing = await tx.smartsheetTender.findUnique({ where: { docketNumber } });
    if (!existing) return { success: false, error: "Record not found" };
    // Lost / Still Scope on a docket with a contract: laser-tender's UI shows "Awarded" and offers no buttons, but its
    // service still writes (databaseSmartsheetService.js:414-415 "allow updates if caller insists"). Kept as it was.
    const old = (existing as Record<string, unknown>)[column] ?? null;
    await tx.smartsheetTender.update({ where: { docketNumber }, data: { [column]: checked.value, lastSyncedAt: new Date() } });
    if (old !== checked.value) await audit(tx, actor, docketNumber, { [column]: { old, new: checked.value } });
    return { success: true, statusChanged: field === "status" && old !== checked.value };
  }).then(({ statusChanged, ...r }: EditResult & { statusChanged?: boolean }) => {
    if (statusChanged) afterStatusSave(docketNumber);
    return r;
  });
}

/** From the second status update on: the AI's next-step suggestion, made after the response so the save is never slowed or
 *  failed by it (Puja, 15-Dec-26). Inside a request it runs in next/server after(); elsewhere (scripts, tests) it is skipped. */
function afterStatusSave(docketNumber: string) {
  if (!process.env.CLAUDE_API_KEY) return;
  const run = async () => {
    try {
      const [{ suggestNextStep }, { anthropicClient }, { db }, { prismaDb }] = await Promise.all([
        import("./status-suggest.ts"), import("./mail-extract.ts"), import("../db.ts"), import("./sql.ts")]);
      await suggestNextStep(prismaDb(db), anthropicClient(), docketNumber);
    } catch (err) {
      console.error("[StatusSuggest]", err instanceof Error ? err.message : err);
    }
  };
  try { after(run); } catch { /* not in a request (scripts, tests): no suggestion */ }
}
