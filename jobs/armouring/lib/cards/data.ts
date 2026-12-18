// Reads stored card issues. The client is passed in so the same code serves the pages and the tests.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { ddMonYy } from "./calendar.ts";
import type { Halt } from "./plan.ts";
import type { No3Checks } from "./no3/checks.ts";
import { latestRules, RulesSchema } from "./rules.ts";
import type { Day, DrumAssemblyRow, DrumNeedRow, DrumStockRow, Feed, LabourRow, PlanRow, SpareRow } from "./sheet.ts";

export type Issue = { id: number; version: string; issueDate: Day; rev: number; d0: Day; loadedAt: Date; /** Set on issues built in the app. */ s8PulledAt: string | null; notPlanned: string[]; prevIssueId: number | null; issueNote: string; /** Not confirmed yet: every page prints the review mark. */ review: boolean; rosterName: string | null; labourProblem: string | null; drumProblem: string | null;
  /** Card 1 guide v4; null on issues made before it. */ cardNo: number | null; /** The issuer's name for it; null = "Production Card No. n". */ cardName?: string | null; periodEnd: Day | null; rulesVersion: number | null; bottleneck: string | null; /** Off days with a note (no job line). */ halts?: Halt[];
  /** Card No. 3 cover checks; null on issues built before them. */ checks?: No3Checks | null };

type Db = Pick<PrismaClient, "cardIssue" | "cardPlan" | "cardLabour" | "cardSpareMen" | "cardDrumNeed" | "cardDrumAssembly" | "cardDrumStock">;
const day = (d: Date): Day => d.toISOString().slice(0, 10);
const order = { orderBy: { rowNo: "asc" } } as const;

/** "17-Nov-26 / Rev 2" */
export const issueName = (i: Pick<Issue, "issueDate" | "rev"> & { checks?: Issue["checks"] }) => `${ddMonYy(i.issueDate)} / Rev ${i.rev}${i.checks?.withdrawn ? " – WITHDRAWN" : ""}`;
/** The withdrawn mark of a card taken back, else null. */
export const withdrawnText = (i: { checks?: Issue["checks"] }) => (i.checks?.withdrawn ? `WITHDRAWN – ${i.checks.withdrawn.why}` : null);
/** What the cards print as their title: the issuer's name for the version, else "Production Card No. n". */
export const cardTitle = (i: Pick<Issue, "cardNo" | "cardName">) => i.cardName || `Production Card No. ${i.cardNo ?? "–"}`;
/** The text in the version box of every card page. */
export const versionLabel = (i: Pick<Issue, "issueDate" | "rev">) => `VERSION ${issueName(i)}`;

/** Every stored issue, newest first. */
export async function getIssues(db: Db): Promise<Issue[]> {
  const rows = await db.cardIssue.findMany({ orderBy: [{ issueDate: "desc" }, { rev: "desc" }] });
  return rows.map((r) => ({ id: r.id, version: r.version, issueDate: day(r.issueDate), rev: r.rev, d0: day(r.d0), loadedAt: r.loadedAt, s8PulledAt: r.s8PulledAt, notPlanned: r.notPlanned, prevIssueId: r.prevIssueId, issueNote: r.issueNote, review: r.review, rosterName: r.rosterName, labourProblem: r.labourProblem, drumProblem: r.drumProblem, cardNo: r.cardNo, cardName: r.cardName, periodEnd: r.periodEnd ? day(r.periodEnd) : null, rulesVersion: r.rulesVersion, bottleneck: r.bottleneck, halts: (r.halts as Halt[] | null) ?? [], checks: (r.checks as No3Checks | null) ?? null }));
}

export async function getCardPlan(db: Db, issueId: number): Promise<PlanRow[]> {
  const [issue, rows] = await Promise.all([db.cardIssue.findUniqueOrThrow({ where: { id: issueId } }), db.cardPlan.findMany({ where: { issueId }, ...order })]);
  return rows.map((r) => ({ ...r, version: issue.version, day: day(r.day), feedStatus: r.feedStatus as PlanRow["feedStatus"], materials: r.materials as PlanRow["materials"], feeds: r.feeds as Feed[], labels: (r.labels as string[] | null) ?? [] }));
}

export async function getLabour(db: Db, issueId: number): Promise<{ labour: LabourRow[]; spare: SpareRow[] }> {
  const [labour, spare] = await Promise.all([db.cardLabour.findMany({ where: { issueId }, ...order }), db.cardSpareMen.findMany({ where: { issueId }, orderBy: [{ day: "asc" }, { shift: "asc" }] })]);
  return {
    labour: labour.map((r) => ({ ...r, version: "", day: day(r.day), shift: r.shift as LabourRow["shift"] })),
    spare: spare.map((r) => ({ version: "", day: day(r.day), shift: r.shift as SpareRow["shift"], men: r.men })),
  };
}

export async function getDrums(db: Db, issueId: number): Promise<{ need: DrumNeedRow[]; assembly: DrumAssemblyRow[]; stock: DrumStockRow[] }> {
  const [need, assembly, stock] = await Promise.all([
    db.cardDrumNeed.findMany({ where: { issueId }, ...order }),
    db.cardDrumAssembly.findMany({ where: { issueId }, ...order }),
    db.cardDrumStock.findMany({ where: { issueId } }),
  ]);
  return {
    need: need.map((r) => ({ ...r, version: "", usedOn: day(r.usedOn), readyBy: day(r.readyBy) })),
    assembly: assembly.map((r) => ({ ...r, version: "", assembleBy: day(r.assembleBy), was: r.was ? day(r.was) : null, usedOn: day(r.usedOn) })),
    stock,
  };
}

/**
 * What Card 1 prints beside the plan rows: its not-planned and to-confirm lists, the rules version it was planned with
 * (the newest for an issue made before guide v4) and men per shift by S4 machine name.
 */
export async function getCard1Extras(db: Pick<PrismaClient, "cardIssue" | "cardNotPlanned" | "cardToConfirm" | "card1Rules" | "machineMen">, issueId: number, rulesVersion: number | null) {
  const [notPlanned, toConfirm, issue] = await Promise.all([
    db.cardNotPlanned.findMany({ where: { issueId }, orderBy: { seq: "asc" } }),
    db.cardToConfirm.findMany({ where: { issueId }, orderBy: { seq: "asc" } }),
    db.cardIssue.findUniqueOrThrow({ where: { id: issueId }, select: { frozen: true } }),
  ]);
  // Men per shift as at the build when the version keeps them (card_issues.frozen), else as now.
  const men = (issue.frozen as { men: [string, number | null][] } | null)?.men ?? (await db.machineMen.findMany()).map((m) => [m.machine, m.menPerShift] as [string, number | null]);
  const rules = rulesVersion ? await db.card1Rules.findUniqueOrThrow({ where: { version: rulesVersion } }).then((r) => RulesSchema.parse(r.rules)) : (await latestRules(db)).rules;
  return { notPlanned, toConfirm: toConfirm.map((t) => t.text), rules, men: new Map(men) };
}
