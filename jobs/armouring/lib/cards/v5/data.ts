// Reads one stored issue for the 8 cards. The client is passed in so the same code serves the pages and the scripts.
import type { PrismaClient } from "../../generated/prisma/client.ts";
import { getCardPlan, getIssues, type Issue } from "../data.ts";
import { latestRules, RulesSchema } from "../rules.ts";
import type { PlanRow } from "../sheet.ts";
import { loadR2, r2FromJson, r2ToJson, type R2, type R2Json } from "./rules.ts";

export type Card5Data = {
  issue: Pick<Issue, "id" | "cardNo" | "cardName" | "issueDate" | "d0" | "periodEnd" | "s8PulledAt" | "bottleneck" | "review" | "loadedAt" | "halts" | "checks">;
  jobs: PlanRow[];
  notPlanned: { customer: string; orders: string; lot: string; reasonCode: string | null; crQty: number | null; sfgQty: number | null }[];
  toConfirm: { seq: number; machine: string; orderRef: string; field: string; valueUsed: string; who: string }[];
  r2: R2;
  /** R1 machines[].workDaysFrom of the WD machines. */
  workDaysFrom: Record<string, string[]>;
  /** Men per shift by machine name (S4 col F through R1 s4Name); null = blank. */
  men: Record<string, number | null>;
  /** When each source was last read before the issue was made, "dd-Mon-yy HH:mm" plant time; null = never. */
  readAt: { sfg: string | null; club: string | null; men: string | null; bom: string | null };
};

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "26-Nov-26 15:23" in plant time (IST). */
export const istStamp = (d: Date) => {
  const t = new Date(d.getTime() + 5.5 * 3_600_000).toISOString();
  return `${t.slice(8, 10)}-${MON[+t.slice(5, 7) - 1]}-${t.slice(2, 4)} ${t.slice(11, 16)}`;
};

type Db = Parameters<typeof getIssues>[0] & Parameters<typeof loadR2>[0] & Pick<PrismaClient, "card5NotPlanned" | "card5ToConfirm" | "card1Rules" | "machineMen" | "syncRun">;

/** What the cards read outside the issue's own rows; stored with each version (card_issues.frozen) so it shows as made. */
export type Frozen = { r2: R2Json; /** Men per shift by S4 machine name. */ men: [string, number | null][]; readAt: Card5Data["readAt"] };

/** The live values as at `loadedAt`: the R2 given, men per shift and the source reads up to then. */
export async function liveInputs(db: Pick<Db, "machineMen" | "syncRun">, loadedAt: Date, r2: R2): Promise<Frozen> {
  const [men, runs] = await Promise.all([
    db.machineMen.findMany(),
    db.syncRun.findMany({ where: { ok: true, at: { lte: new Date(loadedAt.getTime() + 60_000) } }, orderBy: { at: "desc" }, take: 200 }),
  ]);
  const last = (f: (r: (typeof runs)[number]) => boolean) => {
    const r = runs.find(f);
    return r ? istStamp(r.at) : null;
  };
  return {
    r2: r2ToJson(r2),
    men: men.map((m) => [m.machine, m.menPerShift]),
    readAt: {
      sfg: last((r) => (r.source === "SFG clone" && r.tab.startsWith("feed")) || (r.source === "S8" && r.tab === "Order lines")),
      club: last((r) => r.source === "S1" || (r.source === "SFG clone" && r.tab.startsWith("feed"))), // S1 until 12-Dec-26; then SFG refreshes Club & Run
      men: last((r) => r.source === "S4" && r.tab === "Machines"),
      bom: last((r) => (r.source === "SFG clone" && r.tab === "BOM_RM_MASTER") || (r.source === "S8" && r.tab === "Material per item")),
    },
  };
}

export async function getCards5(db: Db, issueId: number): Promise<Card5Data | null> {
  const issue = (await getIssues(db)).find((i) => i.id === issueId);
  if (!issue) return null;
  const [jobs, notPlanned, toConfirm, stored] = await Promise.all([
    getCardPlan(db, issueId),
    db.card5NotPlanned.findMany({ where: { issueId }, orderBy: { seq: "asc" } }),
    db.card5ToConfirm.findMany({ where: { issueId }, orderBy: { seq: "asc" } }),
    db.cardIssue.findUniqueOrThrow({ where: { id: issueId }, select: { frozen: true } }),
  ]);
  const frozen = (stored.frozen as Frozen | null) ?? (await liveInputs(db, issue.loadedAt, await loadR2(db)));
  const r2 = r2FromJson(frozen.r2);
  const r1 = issue.rulesVersion ? RulesSchema.parse((await db.card1Rules.findUniqueOrThrow({ where: { version: issue.rulesVersion } })).rules) : (await latestRules(db)).rules;
  const menBy = new Map(frozen.men);
  return {
    issue,
    jobs,
    notPlanned: notPlanned.map(({ customer, orders, lot, reasonCode, crQty, sfgQty }) => ({ customer, orders, lot, reasonCode, crQty, sfgQty })),
    toConfirm: toConfirm.map(({ seq, machine, orderRef, field, valueUsed, who }) => ({ seq, machine, orderRef, field, valueUsed, who })),
    r2,
    workDaysFrom: Object.fromEntries(r1.machines.filter((m) => m.workDaysFrom).map((m) => [m.machine, m.workDaysFrom!])),
    men: Object.fromEntries(r2.machines.map((m) => [m.machine, menBy.get(r1.machines.find((x) => x.machine === m.machine)?.s4Name ?? m.machine) ?? null])),
    readAt: frozen.readAt,
  };
}
