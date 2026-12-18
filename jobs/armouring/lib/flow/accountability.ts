// Business Flow – who holds each open Phase A item, the handoffs between functions / positions, and how far its
// escalation has gone (baseline rule 3 and backup B3: owner → backup → HOD → MD). Pure; derived only from data:
//   tender: assigned person and the approval level still pending (APP → APS → APM, tender dashboard)
//   enquiry: allocated to (Sales) / account holder (Marketing); quotation: account holder, else the ERP staff (name from
//   the EMP_MASTER copy, else the code); contract line: EMP_NAME on the live SFG line; MC / production order: the stage owner.
// When no person is found the item is listed as "No one holds this". Nothing is sent: display only.
import type { ChainItem, FlowStage } from "./chain.ts";
import { daysBetween, isoDay, NO_LIMIT, type Ball, type StageLimit } from "./clocks.ts";

export type Escalation = "On time" | "Owner" | "Backup" | "HOD" | "MD" | typeof NO_LIMIT;
export const ESCALATION_STEPS: Escalation[] = ["On time", "Owner", "Backup", "HOD", "MD"];
export type Position = "Executive" | "APP" | "APS" | "APM" | "HOD" | "MD" | "Customer";

export type Holder = { person: string | null; function: string; position: Position; since: string | null };
export type HeldItem = {
  key: string;
  stage: 0 | 1 | 2 | 3; // Phase A stage (MC / production order items count under 3)
  flowStage: FlowStage;
  what: string;
  party: string | null;
  holder: string | null; // null = "No one holds this"
  function: string;
  position: Position;
  since: string | null;
  sinceDays: number;
  ball: Ball;
  limitStage: number; // stage whose standard time applies (the one the item is working towards)
  limitDays: number | null;
  late: boolean;
  escalation: Escalation;
  escalateTo: string | null; // the name at that level, when the MD has given it
};
export type Handoff = {
  key: string;
  kind: "function" | "position";
  from: string;
  to: string;
  fromFunction: string;
  toFunction: string;
  fromPosition: Position;
  toPosition: Position;
  crossFunctional: boolean;
  crossPositional: boolean;
  days: number;
  ball: Ball;
  holder: string | null;
  limitDays: number | null;
  status: Escalation;
};
export type HolderSummary = {
  name: string;
  function: string | null;
  held: number;
  late: number;
  oldestDays: number | null;
  oldestKey: string | null;
  escalation: Escalation; // the highest level reached by any item held
  unheld?: number;
};

const PHASE_STAGE: Record<FlowStage, 0 | 1 | 2 | 3> = { tender: 0, enquiry: 1, quotation: 2, contract: 3, mc: 3, prodOrder: 3 };
/** The stage an item at `s` is working towards, whose standard time it is measured against. */
const WORKING_STAGE: Record<FlowStage, number> = { tender: 0, enquiry: 2, quotation: 3, contract: 4, mc: 5, prodOrder: 6 };
const APPROVALS = ["app", "aps", "apm"] as const;

const yes = (v: string | null | undefined) => /^(y|yes|approved|ok)$/i.test((v ?? "").trim());

/** The approval level a tender waits at (first of APP, APS, APM not yet "Y"); null when all are given or not connected. */
export function pendingApproval(i: ChainItem): "APP" | "APS" | "APM" | null {
  const a = i.tender?.approvals;
  if (!a) return null;
  const k = APPROVALS.find((x) => !yes(a[x]));
  return k ? (k.toUpperCase() as "APP" | "APS" | "APM") : null;
}

/** Escalation reached: how many multiples of the standard time have passed (0 = on time, 1 owner … 4+ MD). */
export function escalationOf(days: number, limit: number | null): Escalation {
  if (limit === null) return NO_LIMIT;
  const k = Math.floor(days / limit);
  return ESCALATION_STEPS[Math.min(Math.max(k, 0), 4)];
}
const escalationName = (e: Escalation, l: StageLimit | undefined) => (e === "Owner" ? l?.owner : e === "Backup" ? l?.backup : e === "HOD" ? l?.hod : e === "MD" ? (l?.escalateTo ?? "MD") : null) ?? null;

/** Current holder and the handoff that led to it, for one open item. */
export function holderOf(i: ChainItem, staff: Map<string, string>, limits: StageLimit[]): { holder: Holder; prev: Holder | null } {
  const stageOwner = (n: number) => limits.find((l) => l.stage === n)?.owner ?? null;
  const e = i.enquiry;
  const q = i.quotationLines[0];
  const c = i.contractLines[0];
  switch (i.stage) {
    case "tender": {
      const t = i.tender!;
      const level = pendingApproval(i);
      const since = isoDay(t.vrDate);
      if (level) return { holder: { person: null, function: "Tender cell", position: level, since }, prev: { person: t.assignedTo, function: "Tender cell", position: "Executive", since } };
      return { holder: { person: t.assignedTo ?? stageOwner(0), function: "Tender cell", position: "Executive", since }, prev: null };
    }
    case "enquiry": {
      const since = isoDay(e?.enquiryDate);
      const holder: Holder = { person: e?.allocatedTo ?? e?.accountHolder ?? stageOwner(2), function: e?.allocatedTo ? "Sales" : "Marketing", position: "Executive", since };
      const prev = e?.allocatedTo && e.accountHolder ? { person: e.accountHolder, function: "Marketing", position: "Executive" as Position, since } : null;
      return { holder, prev };
    }
    case "quotation": {
      const since = isoDay(q?.quotationDate);
      const staffName = q?.staffCode ? (staff.get(q.staffCode) ?? q.staffCode) : null;
      // Ball with the customer (PO / LOA awaited); our follow-up person holds it.
      return {
        holder: { person: e?.accountHolder ?? staffName ?? stageOwner(3), function: e?.accountHolder ? "Marketing" : "Sales", position: "Executive", since },
        prev: { person: e?.allocatedTo ?? staffName, function: "Sales", position: "Executive", since },
      };
    }
    case "contract": {
      const since = isoDay(c?.contractDate);
      // SC → MC release: Sales → Planning (baseline gap 3).
      return { holder: { person: i.live?.owner ?? e?.accountHolder ?? stageOwner(4), function: "Sales", position: "Executive", since }, prev: null };
    }
    case "mc":
    case "prodOrder": {
      const since = isoDay(c?.contractDate);
      const n = WORKING_STAGE[i.stage];
      return { holder: { person: stageOwner(n), function: "Planning", position: "Executive", since }, prev: { person: i.live?.owner ?? null, function: "Sales", position: "Executive", since } };
    }
    default:
      return { holder: { person: null, function: "Sales", position: "Executive", since: isoDay(e?.enquiryDate) }, prev: null };
  }
}

/** Open (not lost) items with their holder, escalation and handoff. `today` is yyyy-mm-dd. */
export function accountability(items: ChainItem[], limits: StageLimit[], staff: Map<string, string>, today: string): { items: HeldItem[]; handoffs: Handoff[] } {
  const held: HeldItem[] = [];
  const handoffs: Handoff[] = [];
  for (const i of items) {
    if (i.lost || !i.stage) continue;
    const { holder, prev } = holderOf(i, staff, limits);
    const limitStage = WORKING_STAGE[i.stage];
    const limit = limits.find((l) => l.stage === limitStage);
    const sinceDays = holder.since ? Math.max(0, daysBetween(holder.since, today)) : 0;
    const escalation = escalationOf(sinceDays, limit?.standardDays ?? null);
    const ball: Ball = i.stage === "quotation" ? "Customer" : "Us";
    const late = escalation !== "On time" && escalation !== NO_LIMIT;
    held.push({
      key: i.key,
      stage: PHASE_STAGE[i.stage],
      flowStage: i.stage,
      what: describe(i),
      party: i.party,
      holder: holder.person,
      function: holder.function,
      position: holder.position,
      since: holder.since,
      sinceDays,
      ball,
      limitStage,
      limitDays: limit?.standardDays ?? null,
      late,
      escalation,
      escalateTo: escalationName(escalation, limit),
    });
    const crossTo = i.stage === "quotation" ? { function: "Customer", position: "Customer" as Position } : { function: holder.function, position: holder.position };
    const from = prev ?? null;
    if (from && (from.function !== crossTo.function || from.position !== crossTo.position)) {
      const crossFunctional = from.function !== crossTo.function;
      handoffs.push({
        key: i.key,
        kind: crossFunctional ? "function" : "position",
        from: crossFunctional ? from.function : from.position,
        to: crossFunctional ? crossTo.function : crossTo.position,
        fromFunction: from.function,
        toFunction: crossTo.function,
        fromPosition: from.position,
        toPosition: crossTo.position,
        crossFunctional,
        crossPositional: from.position !== crossTo.position,
        days: sinceDays,
        ball,
        holder: holder.person,
        limitDays: limit?.standardDays ?? null,
        status: escalation,
      });
    }
  }
  return { items: held, handoffs };
}

function describe(i: ChainItem): string {
  switch (i.stage) {
    case "tender":
      return `Tender ${i.tender?.tenderRefNo ?? i.tender?.tenderVrno ?? ""}`.trim();
    case "enquiry":
      return `Enquiry ${i.enquiry?.docketNo ?? ""}`.trim();
    case "quotation":
      return `Quotation ${i.quotationLines[0]?.quotationNo ?? ""}/${i.quotationLines[0]?.slno ?? ""}`;
    default:
      return `${i.stage === "mc" ? "MC of " : i.stage === "prodOrder" ? "Production order of " : "Sales contract "}${i.contractLines[0]?.contractNo ?? ""}/${i.contractLines[0]?.slno ?? ""}`;
  }
}

const rank = (e: Escalation) => (e === NO_LIMIT ? -1 : ESCALATION_STEPS.indexOf(e));

/** Per person or per function: items held, late, oldest, highest escalation. Items with no holder go under "No one holds this". */
export function summarise(items: HeldItem[], by: "person" | "function"): HolderSummary[] {
  const groups = new Map<string, HeldItem[]>();
  for (const i of items) {
    const k = by === "person" ? (i.holder ?? "No one holds this") : i.function;
    groups.set(k, [...(groups.get(k) ?? []), i]);
  }
  return [...groups]
    .map(([name, xs]) => {
      const oldest = xs.reduce<HeldItem | null>((a, b) => (!a || b.sinceDays > a.sinceDays ? b : a), null);
      const fns = [...new Set(xs.map((x) => x.function))];
      return {
        name,
        function: by === "function" ? name : fns.length === 1 ? fns[0] : fns.join(", "),
        held: xs.length,
        late: xs.filter((x) => x.late).length,
        oldestDays: oldest?.sinceDays ?? null,
        oldestKey: oldest?.key ?? null,
        escalation: xs.reduce<Escalation>((a, x) => (rank(x.escalation) > rank(a) ? x.escalation : a), xs.some((x) => x.escalation !== NO_LIMIT) ? "On time" : NO_LIMIT),
        unheld: xs.filter((x) => !x.holder).length,
      };
    })
    .sort((a, b) => b.late - a.late || b.held - a.held);
}

/** Tenders waiting at each approval level (APP / APS / APM). */
export function approvalsStuck(items: ChainItem[], today: string): { level: "APP" | "APS" | "APM"; count: number; oldestDays: number | null }[] {
  return (["APP", "APS", "APM"] as const).map((level) => {
    const xs = items.filter((i) => !i.lost && i.stage === "tender" && pendingApproval(i) === level);
    const ages = xs.map((i) => isoDay(i.tender?.vrDate)).filter((d): d is string => !!d).map((d) => daysBetween(d, today));
    return { level, count: xs.length, oldestDays: ages.length ? Math.max(...ages) : null };
  });
}
