// "Allocate tender": ported from laser-tender lib/tenderAllocation.ts (and lib/enquiryRead.ts:55-70 ensureTenderRows).
// Unallocated dockets of the two account holders go round-robin to the assignees (table tender_assignee), category by category, the
// rotation continuing from how many dockets they already hold. Writes are conditional (still unallocated), batched by
// 100. Also called by the daily job as allocateTenders(db, actor). Each allocation is written to audit_log.
import { Prisma, type PrismaClient } from "../generated/prisma/client.ts";

type Db = Pick<PrismaClient, "smartsheetTender" | "tenderAssignee" | "auditLog" | "$transaction" | "$executeRaw">;

// tenderAllocation.ts:4-6
export const TENDER_ALLOCATION_ACCOUNT_HOLDERS = ["PUJA AGARWAL", "SK TOUHID ALAM"] as const;
export const TENDER_ALLOCATION_CATEGORIES = ["null", "tender", "budgetary", "purchase"] as const;

export type TenderAllocationCategory = (typeof TENDER_ALLOCATION_CATEGORIES)[number];
export type TenderAllocationAssignee = string;

/** tenderAllocation.ts:11-15: the people tenders are allocated to (table tender_assignee), in rotation order. */
export async function readAssigneeNames(db: Pick<Db, "tenderAssignee">): Promise<string[]> {
  return (await db.tenderAssignee.findMany({ select: { name: true }, orderBy: { name: "asc" } })).map((r) => r.name);
}

export interface TenderAllocationRow {
  id: string;
  docketNumber: string | null;
  accountHolder: string | null;
  tenderPurchase: string | null;
  allocatedTo: string | null;
}

export interface TenderAllocationAssignment {
  id: string;
  docketNumber: string | null;
  accountHolder: string | null;
  tenderPurchase: string | null;
  category: TenderAllocationCategory;
  before: { allocatedTo: string | null };
  after: { allocatedTo: TenderAllocationAssignee };
}

export interface TenderAllocationPlan {
  assignees: string[];
  totalMatched: number;
  totalUpdated: number;
  byCategory: Record<TenderAllocationCategory, { total: number; skipped: number } & Record<TenderAllocationAssignee, number>>;
  rows: TenderAllocationAssignment[];
}

// tenderAllocation.ts:36-43
export function classifyTenderPurchase(value: string | null): TenderAllocationCategory {
  const normalized = value?.trim().toLowerCase() ?? "";
  if (!normalized) return "null";
  if (normalized.includes("budgetary") || normalized.includes("bugetary")) return "budgetary";
  if (normalized.includes("tender")) return "tender";
  if (normalized.includes("purchase")) return "purchase";
  return "null";
}

// tenderAllocation.ts:45-51
function emptyPlan(assignees: string[]): TenderAllocationPlan["byCategory"] {
  return Object.fromEntries(
    TENDER_ALLOCATION_CATEGORIES.map((category) => [category, { total: 0, skipped: 0, ...Object.fromEntries(assignees.map((a) => [a, 0])) }]),
  ) as TenderAllocationPlan["byCategory"];
}

// tenderAllocation.ts:53-56
function compareDocket(a: TenderAllocationRow, b: TenderAllocationRow): number {
  return (a.docketNumber ?? "").localeCompare(b.docketNumber ?? "", undefined, { numeric: true, sensitivity: "base" }) || a.id.localeCompare(b.id);
}

const NO_ASSIGNEES = "No assignees configured (table tender_assignee is empty)";

// tenderAllocation.ts:58-59: blank counts as unallocated, as on the dashboard.
const UNALLOCATED = [{ allocatedTo: null }, { allocatedTo: "" }];

/**
 * tenderAllocation.ts:72-105, the pure part: group by category, sort by docket, hand out round-robin starting at
 * `startIndex` (how many dockets the assignees already hold, so a small daily batch does not always go to the first names).
 */
export function planAllocation(rows: TenderAllocationRow[], startIndex: number, assignees: string[]): TenderAllocationPlan {
  if (assignees.length === 0) throw new Error(NO_ASSIGNEES);
  const grouped = new Map<TenderAllocationCategory, TenderAllocationRow[]>(TENDER_ALLOCATION_CATEGORIES.map((c) => [c, []]));
  for (const row of rows) grouped.get(classifyTenderPurchase(row.tenderPurchase))!.push(row);
  for (const categoryRows of grouped.values()) categoryRows.sort(compareDocket);

  const byCategory = emptyPlan(assignees);
  const assignments: TenderAllocationAssignment[] = [];
  let assignmentIndex = startIndex;
  for (const category of TENDER_ALLOCATION_CATEGORIES) {
    const categoryRows = grouped.get(category)!;
    byCategory[category].total = categoryRows.length;
    for (const row of categoryRows) {
      const assignee = assignees[assignmentIndex % assignees.length];
      assignmentIndex += 1;
      byCategory[category][assignee] += 1;
      assignments.push({ id: row.id, docketNumber: row.docketNumber, accountHolder: row.accountHolder, tenderPurchase: row.tenderPurchase, category, before: { allocatedTo: row.allocatedTo }, after: { allocatedTo: assignee } });
    }
  }
  return { assignees, totalMatched: rows.length, totalUpdated: 0, byCategory, rows: assignments };
}

/**
 * laser-tender lib/enquiryRead.ts:55-70: enquiries of these account holders with no SmartsheetTender row yet (mail-created,
 * or synced before the legacy sync saw them) get one, or nothing could allocate them. Returns how many were created.
 */
export async function ensureTenderRows(db: Pick<Db, "$executeRaw">, accountHolders: readonly string[]): Promise<number> {
  return db.$executeRaw`
    INSERT INTO "SmartsheetTender" (id, "updatedAt", "docketNumber", "partyName", "accountHolder", "tenderPurchase", "enquiryDate")
    SELECT gen_random_uuid()::text, now(), btrim(e.docket_no), NULLIF(btrim(e.party_name), ''), NULLIF(btrim(e.account_holder), ''),
           NULLIF(btrim(e.enquiry_category), ''), to_char(e.enquiry_date, 'YYYY-MM-DD')
      FROM enquiry e
     WHERE e.deleted_at IS NULL AND btrim(e.account_holder) = ANY(${[...accountHolders]}::text[])
       AND NOT EXISTS (SELECT 1 FROM "SmartsheetTender" t WHERE t."docketNumber" = btrim(e.docket_no))
    ON CONFLICT ("docketNumber") DO NOTHING`;
}

// tenderAllocation.ts:61-106
export async function createTenderAllocationPlan(db: Db): Promise<TenderAllocationPlan> {
  const assignees = await readAssigneeNames(db);
  if (assignees.length === 0) throw new Error(NO_ASSIGNEES); // tenderAllocation.ts:69-70: before any row is created
  await ensureTenderRows(db, TENDER_ALLOCATION_ACCOUNT_HOLDERS);
  const rows = (await db.smartsheetTender.findMany({
    where: { OR: UNALLOCATED, accountHolder: { in: [...TENDER_ALLOCATION_ACCOUNT_HOLDERS] } },
    select: { id: true, docketNumber: true, accountHolder: true, tenderPurchase: true, allocatedTo: true },
  })) as TenderAllocationRow[];
  const startIndex = await db.smartsheetTender.count({ where: { allocatedTo: { in: assignees } } });
  return planAllocation(rows, startIndex, assignees);
}

// tenderAllocation.ts:108-159
export async function applyTenderAllocationPlan(db: Db, plan: TenderAllocationPlan, actor: string): Promise<TenderAllocationPlan> {
  if (plan.rows.length === 0) return plan;
  const updatedIds = new Set<string>();
  const where = (ids: string[]) => ({ id: { in: ids }, OR: UNALLOCATED, accountHolder: { in: [...TENDER_ALLOCATION_ACCOUNT_HOLDERS] } });
  await db.$transaction(
    async (tx) => {
      for (const assignee of plan.assignees) {
        const assignments = plan.rows.filter((row) => row.after.allocatedTo === assignee);
        for (let offset = 0; offset < assignments.length; offset += 100) {
          const batch = assignments.slice(offset, offset + 100);
          const done: TenderAllocationAssignment[] = [];
          const changed = await tx.smartsheetTender.updateMany({ where: where(batch.map((r) => r.id)), data: { allocatedTo: assignee, lastSyncedAt: new Date() } });
          if (changed.count === batch.length) done.push(...batch);
          else {
            // A concurrent assignment made part of the batch ineligible: resolve exact ids one by one, each write still conditional.
            for (const row of batch) {
              const r = await tx.smartsheetTender.updateMany({ where: where([row.id]), data: { allocatedTo: assignee, lastSyncedAt: new Date() } });
              if (r.count === 1) done.push(row);
            }
          }
          done.forEach((r) => updatedIds.add(r.id));
          if (done.length)
            await tx.auditLog.createMany({
              data: done.map((r) => ({ actor, action: "UPDATE", table_name: "SmartsheetTender", pk: r.docketNumber ?? r.id, changes: { allocatedTo: { old: r.before.allocatedTo, new: assignee }, via: "Allocate tender" } as Prisma.InputJsonValue })),
            });
        }
      }
    },
    { maxWait: 5000, timeout: 30000 },
  );
  const resultRows = plan.rows.map((row) => {
    if (updatedIds.has(row.id)) return row;
    const bucket = plan.byCategory[row.category];
    bucket.skipped += 1;
    bucket[row.after.allocatedTo] -= 1;
    bucket.total -= 1;
    return { ...row, after: { allocatedTo: row.before.allocatedTo as TenderAllocationAssignee } };
  });
  return { ...plan, totalUpdated: updatedIds.size, rows: resultRows };
}

/** laser-tender actions/tenders.ts:38-56 allocateTenders, minus the auth (the caller's job): plan, then apply. */
export async function allocateTenders(db: Db, actor: string): Promise<TenderAllocationPlan> {
  return applyTenderAllocationPlan(db, await createTenderAllocationPlan(db), actor);
}
