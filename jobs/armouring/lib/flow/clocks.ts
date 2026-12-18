// Business Flow – response clocks for the Phase A gaps (baseline rule 4: every gap has a clock). Pure; tests in
// tests/flow/chain.test.ts. Limits come from flow_stage_limits; a NULL limit is the MD's open decision and is shown as
// "No limit set – MD to give", never red. Nothing is sent: display only.
//
// Clock → stage whose standard time applies (the stage whose done proof stops the clock):
//   Tender       (stage 0): tender date → bid submitted; also late once the tender's own due date passes unbid. Ball: Us.
//   Enquiry → Quotation (stage 2): enquiry date → first quotation date of that docket. Ball: Us (Sales). Customer response time.
//   Quotation → SC      (stage 3): quotation date → first contract date of that quotation. Ball: Customer.
import { contractsOf, docketOf, lostOf, norm, refs, type ChainInput } from "./chain.ts";
import { workingDaysBetween, type FlowRules } from "./rules.ts";
import type { EnquiryRow, TenderRow } from "./types.ts";

export const NO_LIMIT = "No limit set – MD to give";
export type Ball = "Us" | "Customer";
export type ClockGap = "tender" | "enqToQuote" | "quoteToSc";
export const CLOCK_GAPS: Record<ClockGap, { label: string; stage: 0 | 2 | 3; ball: Ball }> = {
  tender: { label: "Tender due → bid submitted", stage: 0, ball: "Us" },
  enqToQuote: { label: "Enquiry → Quotation", stage: 2, ball: "Us" },
  quoteToSc: { label: "Quotation → SC", stage: 3, ball: "Customer" },
};

/** One stage's standard time, owners and escalation (flow_stage_limits). Null = MD to give. */
export type StageLimit = {
  stage: number;
  label: string;
  standardDays: number | null;
  owner: string | null;
  backup: string | null;
  hod: string | null;
  escalateTo: string | null;
};

export type ClockStatus = "On time" | "Late" | typeof NO_LIMIT | "Lost" | "Closed in ERP" | "Not participated";
export type ClockRow = {
  key: string; // document no. for the chain page: tender ref. no. (else VRNO), docket, quotation no.
  gapId: ClockGap;
  gap: string;
  stage: 0 | 2 | 3; // stage whose standard time applies
  party: string | null;
  from: string | null; // yyyy-mm-dd the clock started
  to: string | null; // yyyy-mm-dd it stopped; null while open (or closed without a date)
  open: boolean;
  days: number; // open so far, or taken when closed
  ball: Ball;
  owner: string | null; // the person on it (assigned / allocated / account holder)
  limitDays: number | null;
  status: ClockStatus;
  late: boolean;
  why: string | null;
  month: string | null; // yyyy-mm of `from`, for the summary
};

const DAY = 86_400_000;
/** yyyy-mm-dd at the start of the text, else null. */
export const isoDay = (v: string | null | undefined) => /^(\d{4}-\d{2}-\d{2})/.exec(v ?? "")?.[1] ?? null;
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const minDay = (xs: (string | null | undefined)[]) => xs.map(isoDay).filter((d): d is string => !!d).sort()[0] ?? null;

function judge(days: number, limit: number | null, open: boolean, extraLate: string | null): { status: ClockStatus; late: boolean; why: string | null } {
  if (extraLate) return { status: "Late", late: true, why: extraLate };
  if (limit === null) return { status: NO_LIMIT, late: false, why: null };
  return days > limit ? { status: "Late", late: true, why: `${days} days ${open ? "open" : "taken"}, limit ${limit}` } : { status: "On time", late: false, why: null };
}

/** Every Phase A clock. `today` is yyyy-mm-dd (plant day). Items on no stage (doubtful mails) have no clock yet. */
export function buildClocks(input: ChainInput, limits: StageLimit[], today: string, cal?: Pick<FlowRules, "workDays" | "holidays" | "followUpEveryDays">): ClockRow[] {
  // With the rules (Puja 10-Dec-26, item 6): days are working days, Mon–Sat, and a holiday stops the timer.
  const span = (a: string, b: string) => (cal ? workingDaysBetween(a, b, cal) : daysBetween(a, b));
  const limitOf = (stage: number) => limits.find((l) => l.stage === stage)?.standardDays ?? null;
  const out: ClockRow[] = [];
  const contracts = contractsOf(input);

  // ── Tender: tender date → bid submitted ──
  for (const t of input.tenders) {
    const from = isoDay(t.vrDate);
    if (!from) continue;
    const g = CLOCK_GAPS.tender;
    const due = isoDay(t.dueDate ?? t.deadline);
    const bidDay = isoDay(t.bidSubmitted);
    const bid = bidDay !== null || (!!t.bidSubmitted?.trim() && !/^(no|n|pending|-)$/i.test(t.bidSubmitted.trim()));
    const base = { key: t.tenderRefNo ?? t.tenderVrno, gapId: "tender" as const, gap: g.label, stage: g.stage, party: t.customer ?? t.utility, from, ball: g.ball, owner: t.assignedTo, limitDays: limitOf(g.stage), month: from.slice(0, 7) };
    if (t.participation === "Not participated") {
      out.push({ ...base, to: null, open: false, days: span(from, today), status: "Not participated", late: false, why: t.participationReason });
      continue;
    }
    const to = bidDay;
    const open = !bid;
    const days = span(from, to ?? (open ? today : (due ?? today)));
    const pastDue = open && due && today > due ? `Due date ${due} passed, bid not submitted` : !open && to && due && to > due ? `Bid submitted ${to}, after the due date ${due}` : null;
    out.push({ ...base, to, open, days, ...judge(days, base.limitDays, open, pastDue) });
  }

  // ── Gap 1: enquiry → first quotation (customer response time) ──
  const qDate = new Map<string, string>();
  for (const q of input.quotations) {
    const d = isoDay(q.quotationDate);
    const k = norm(q.quotationNo)!;
    if (d && (!qDate.has(k) || d < qDate.get(k)!)) qDate.set(k, d);
  }
  const tenderOfDocket = new Map<string, TenderRow>();
  for (const t of input.tenders) if (docketOf(t.docketNo)) tenderOfDocket.set(docketOf(t.docketNo)!, t);
  for (const e of input.enquiries) {
    const from = isoDay(e.enquiryDate);
    if (!from || e.needsHuman) continue;
    const g = CLOCK_GAPS.enqToQuote;
    const to = minDay([e.quotationDate, ...refs(e.quotationNo).map((r) => qDate.get(r) ?? null)]);
    const lost = lostOf(tenderOfDocket.get(docketOf(e.docketNo) ?? "") ?? null, e);
    const base = { key: e.docketNo, gapId: "enqToQuote" as const, gap: g.label, stage: g.stage, party: e.party, from, ball: g.ball, owner: e.allocatedTo ?? e.accountHolder, limitDays: limitOf(g.stage), month: from.slice(0, 7) };
    if (!to && lost) {
      out.push({ ...base, to: null, open: false, days: span(from, today), status: "Lost", late: false, why: lost });
      continue;
    }
    const days = span(from, to ?? today);
    out.push({ ...base, to, open: !to, days, ...judge(days, base.limitDays, !to, null) });
  }

  // ── Gap 2: quotation → first contract (ball with the customer) ──
  const cDate = new Map<string, string>();
  for (const c of contracts) {
    const d = isoDay(c.contractDate);
    const k = norm(c.quotationNo);
    if (d && k && (!cDate.has(k) || d < cDate.get(k)!)) cDate.set(k, d);
  }
  const enqOfQuote = new Map<string, EnquiryRow>();
  for (const e of input.enquiries) for (const r of refs(e.quotationNo)) if (!enqOfQuote.has(r)) enqOfQuote.set(r, e);
  const tenderByVrno = new Map(input.tenders.map((t) => [norm(t.tenderVrno)!, t]));
  const linesOf = new Map<string, typeof input.quotations>();
  for (const q of input.quotations) linesOf.set(norm(q.quotationNo)!, [...(linesOf.get(norm(q.quotationNo)!) ?? []), q]);
  const seen = new Set<string>();
  for (const q of input.quotations) {
    const k = norm(q.quotationNo)!;
    if (seen.has(k)) continue;
    seen.add(k);
    const from = qDate.get(k);
    if (!from) continue;
    const g = CLOCK_GAPS.quoteToSc;
    const lines = linesOf.get(k)!;
    const to = cDate.get(k) ?? null;
    const enq = enqOfQuote.get(k) ?? null;
    const tender = (q.tenderVrno && tenderByVrno.get(norm(q.tenderVrno)!)) || (enq && tenderOfDocket.get(docketOf(enq.docketNo) ?? "")) || null;
    const base = { key: q.quotationNo, gapId: "quoteToSc" as const, gap: g.label, stage: g.stage, party: q.client ?? enq?.party ?? null, from, ball: g.ball, owner: enq?.accountHolder ?? enq?.allocatedTo ?? q.staffCode, limitDays: limitOf(g.stage), month: from.slice(0, 7) };
    if (!to) {
      const lost = lostOf(tender, enq);
      if (lost) {
        out.push({ ...base, to: null, open: false, days: span(from, today), status: "Lost", late: false, why: lost });
        continue;
      }
      if (lines.every((l) => /^(y|yes|closed?)$/i.test(l.closed?.trim() ?? ""))) {
        out.push({ ...base, to: null, open: false, days: span(from, today), status: "Closed in ERP", late: false, why: "Quotation closed in ERP without a contract" });
        continue;
      }
    }
    const days = span(from, to ?? today);
    const judged = judge(days, base.limitDays, !to, null);
    // Follow-up every N working days while the quotation is open (Pritikana, tagging Touhid): shown, never sent.
    if (!to && cal && days >= cal.followUpEveryDays && !judged.late) judged.why = `Follow-up due: ${days} working days since the quotation (every ${cal.followUpEveryDays})`;
    out.push({ ...base, to, open: !to, days, ...judged });
  }
  return out;
}

export type ResponseStat = { group: string; closed: number; open: number; late: number; median: number | null; p90: number | null };

/** Nearest-rank percentile of sorted numbers. */
export function percentile(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

/** Median and 90th percentile of days taken (closed clocks) per month or per person, for one gap. */
export function responseSummary(rows: ClockRow[], gap: ClockGap, by: "month" | "person"): ResponseStat[] {
  const groups = new Map<string, ClockRow[]>();
  for (const r of rows) {
    if (r.gapId !== gap) continue;
    const g = (by === "month" ? r.month : r.owner) ?? (by === "month" ? "No date" : "Not allocated");
    groups.set(g, [...(groups.get(g) ?? []), r]);
  }
  return [...groups]
    .map(([group, rs]) => {
      const taken = rs.filter((r) => !r.open && r.to).map((r) => r.days).sort((a, b) => a - b);
      return { group, closed: taken.length, open: rs.filter((r) => r.open).length, late: rs.filter((r) => r.late).length, median: percentile(taken, 50), p90: percentile(taken, 90) };
    })
    .sort((a, b) => (by === "month" ? (a.group < b.group ? 1 : -1) : b.closed + b.open - (a.closed + a.open)));
}
