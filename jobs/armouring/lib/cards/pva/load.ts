// What the Plan vs Actual screen and card read for a range of dates: the plan of the latest Production Card covering each
// date, the actuals (lib/cards/pva/actuals.ts – not connected yet), the reasons entered, and the rules in force.
import { cachedCards5, cachedIssues } from "@/lib/cached";
import type { Issue } from "@/lib/cards/data";
import type { Card5Data } from "@/lib/cards/v5/data";
import { db, dbFor } from "@/lib/db";
import type { PlantId } from "@/lib/plants";
import { loadActuals } from "./actuals.ts";
import { compareDay, lockAt, planLines, pvaRules, type PvaRow, type PvaRules, type Reason, type Shift } from "./logic.ts";

/** The latest issued Production Card covering `day` (withdrawn ones skipped); null = none. Issues come newest first. */
export function issueFor(issues: Issue[], day: string): Issue | null {
  return issues.find((i) => !i.checks?.withdrawn && i.d0 <= day && (!i.periodEnd || day <= i.periodEnd)) ?? null;
}

/** Machine → section as the card prints it (R2 sections; the section key when it has no title). */
export function sectionMap(data: Card5Data | null): (machine: string) => string {
  const title = new Map((data?.r2.sections ?? []).map((s) => [s.section, s.title || s.section]));
  const of = new Map((data?.r2.machines ?? []).map((m) => [m.machine, title.get(m.section) ?? m.section]));
  return (machine) => of.get(machine) ?? "";
}

export async function rulesNow(plant: PlantId): Promise<PvaRules> {
  const r = await dbFor(plant).card1Rules.findFirst({ orderBy: { version: "desc" }, select: { rules: true } });
  return pvaRules(r?.rules ?? null);
}

export type PvaDay = { day: string; issue: Issue | null; rows: PvaRow[]; connected: boolean; actualAt: string | null };

const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysFrom = (from: string, to: string) => {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDay(d, 1)) out.push(d);
  return out;
};

/** Every date from `from` to `to` compared. One reasons query for the range; each card read once (cached). */
export async function loadRange(plant: PlantId, from: string, to: string, rules: PvaRules): Promise<PvaDay[]> {
  const issues = await cachedIssues(plant);
  const days = daysFrom(from, to);
  const stored = await db.pvaReason.findMany({ where: { plant, day: { gte: from, lte: to } } });
  const reasons = Map.groupBy(
    stored.map((r): Reason => ({ day: r.day, shift: r.shift as Shift, machine: r.machine, prodOrder: r.prodOrder, stage: r.stage, reason: r.reason, remark: r.remark, enteredBy: r.enteredBy, enteredAt: r.enteredAt })),
    (r) => r.day,
  );
  const cards = new Map<number, Card5Data | null>();
  const card = async (i: Issue) => {
    if (!cards.has(i.id)) cards.set(i.id, await cachedCards5(plant, i.id));
    return cards.get(i.id)!;
  };
  const out: PvaDay[] = [];
  for (const day of days) {
    const issue = issueFor(issues, day);
    const data = issue ? await card(issue) : null;
    const sectionOf = sectionMap(data);
    const actual = await loadActuals(plant, day);
    const rows = compareDay(data ? planLines(data.jobs, day, sectionOf) : [], actual?.rows ?? null, reasons.get(day) ?? [], rules.metLimitPct, sectionOf);
    out.push({ day, issue, rows, connected: actual !== null, actualAt: actual?.at ?? null });
  }
  return out;
}

/** Reopenings in force for a date (latest first). */
export async function reopensFor(plant: PlantId, day: string) {
  return db.pvaReopen.findMany({ where: { plant, day }, orderBy: { at: "desc" } });
}

/** Entry state of a date · shift now: when it locks (null = no limit set), whether that is past, and the reopenings in force. */
export async function entryState(plant: PlantId, day: string, shift: Shift, rules: PvaRules) {
  const limit = lockAt(day, shift, rules);
  const now = Date.now();
  const past = !!limit && now > limit.getTime();
  const reopened = past ? (await reopensFor(plant, day)).filter((r) => r.shift === shift && r.until.getTime() > now) : [];
  return { limit, past, reopened, locked: (machine: string) => past && !reopened.some((r) => r.machine === "*" || r.machine === machine) };
}
