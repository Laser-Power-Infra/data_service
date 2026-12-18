// DI mails: pure rules. A DI (dispatch instruction) is requested by mail after inspection, needs two internal approvals –
// finance and the marketing person – and is then entered in the ERP. Read from the same mailbox as MC mails.
import { type McKind, numbersIn } from "./mc.ts";

const DI_WORDS = /\b(d\.\s?i\.?|di|dispatch instruction|despatch instruction)\b/i;
const MC_WORDS = /\b(m\.?\s?c\.?|manufacturing clearance)\b/i;
const ASKS = /\b(request(ed|ing)?|kindly (issue|raise|release|approve|create)|please (issue|raise|release|approve|create)|for (your )?approval|seeking approval|approval required)\b/i;
const APPROVES = /\b(approved|approval (is )?(granted|given|accorded)|ok(ay)? to (proceed|issue|release|dispatch)|you may (issue|proceed|release)|go ahead|no objection|cleared)\b/i;
const NOT_YET = /\b(not (yet )?approved|awaiting approval|pending (for )?approval|yet to be approved|for (your )?approval|not cleared)\b/i;
const FINANCE = /\b(finance|accounts|a\/c|cfo|payment (received|cleared|realised|realized))\b/i;

/** Topic of a mail: DI when it speaks of a DI (and not only of an MC), MC when it speaks of an MC, else null. */
export function topicOf(subject: string): "di" | "mc" | null {
  if (DI_WORDS.test(subject)) return "di";
  if (MC_WORDS.test(subject)) return "mc";
  return null;
}

/**
 * Kind of a DI mail: an approval by finance (sender in the finance list, or finance words in the reply) or by marketing
 * (anyone else), a request, or other. Judged on the reply above the quoted earlier mails.
 */
export function diKind(subject: string, text: string, sender: string, financeSenders: string[]): McKind {
  const top = text.split(/\n\s*(on .{5,80} wrote:|-{2,}\s*original message|from:\s)/i)[0] ?? text;
  const nums = numbersIn(`${subject}\n${text}`);
  if (APPROVES.test(top) && !NOT_YET.test(top)) {
    const from = sender.toLowerCase();
    return financeSenders.some((f) => f && from.includes(f.toLowerCase())) || FINANCE.test(top) ? "finance_approval" : "marketing_approval";
  }
  if (ASKS.test(`${subject}\n${top}`) || nums.contractNos.length || nums.offerNos.length || nums.inspectionNos.length || nums.mcNos.length) return "request";
  return "other";
}

export type DiMailRow = { threadId: string; receivedAt: Date; kind: McKind; contractNos: string[]; mcNos: string[]; offerNos: string[]; inspectionNos: string[]; subject: string; gmailId: string };
export type DiStatus = "Requested" | "Finance approved" | "Marketing approved" | "Approved" | "DI entered";
export type DiRequest = {
  threadId: string; contractNos: string[]; mcNos: string[]; offerNos: string[]; inspectionNos: string[];
  requestedAt: Date; financeAt: Date | null; marketingAt: Date | null; status: DiStatus; daysWaiting: number | null; subject: string; lastMail: string;
};

const uniq = (xs: string[]) => [...new Set(xs)].sort();

/**
 * One DI request per mail thread naming a contract, MC, offer or inspection. DI entered when every inspection it names
 * has no DI pending in the ERP any more (or, naming none, when its contracts have nothing inspected left without DI);
 * Approved when both finance and marketing approved; else the one approval given, or Requested.
 */
export function diRequests(mails: DiMailRow[], diPendingInspections: Set<string>, diPendingContracts: Set<string>, today: Date): DiRequest[] {
  const threads = new Map<string, DiMailRow[]>();
  for (const m of mails) if (m.kind !== "other") threads.set(m.threadId, [...(threads.get(m.threadId) ?? []), m]);
  const out: DiRequest[] = [];
  for (const [threadId, ms] of threads) {
    ms.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
    const pick = (k: keyof Pick<DiMailRow, "contractNos" | "mcNos" | "offerNos" | "inspectionNos">) => uniq(ms.flatMap((m) => m[k]));
    const [contractNos, mcNos, offerNos, inspectionNos] = [pick("contractNos"), pick("mcNos"), pick("offerNos"), pick("inspectionNos")];
    if (!contractNos.length && !mcNos.length && !offerNos.length && !inspectionNos.length) continue;
    const first = ms.find((m) => m.kind === "request") ?? ms[0];
    const finance = ms.find((m) => m.kind === "finance_approval");
    const marketing = ms.find((m) => m.kind === "marketing_approval" || m.kind === "approval");
    const entered = inspectionNos.length ? inspectionNos.every((i) => !diPendingInspections.has(i)) : contractNos.length > 0 && contractNos.every((c) => !diPendingContracts.has(c));
    const status: DiStatus = entered ? "DI entered" : finance && marketing ? "Approved" : finance ? "Finance approved" : marketing ? "Marketing approved" : "Requested";
    out.push({
      threadId, contractNos, mcNos, offerNos, inspectionNos,
      requestedAt: first.receivedAt, financeAt: finance?.receivedAt ?? null, marketingAt: marketing?.receivedAt ?? null, status,
      daysWaiting: entered ? null : Math.max(0, Math.floor((today.getTime() - first.receivedAt.getTime()) / 86_400_000)),
      subject: first.subject, lastMail: ms[ms.length - 1].gmailId,
    });
  }
  return out.sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime());
}

export type PendingInspection = { inspectionNo: string; offerNo: string | null; mcNo: string | null; contractNo: string | null; itemCode: string; qtyDiPending: number; inspectionDate: Date | null };

/** Inspected with DI pending in the ERP, and no DI mail naming its inspection, offer, MC or contract: the DI was never asked for. */
export function notRequested(pending: PendingInspection[], requests: DiRequest[]): PendingInspection[] {
  const named = new Set(requests.flatMap((r) => [...r.inspectionNos, ...r.offerNos, ...r.mcNos, ...r.contractNos]));
  return pending.filter((p) => ![p.inspectionNo, p.offerNo, p.mcNo, p.contractNo].some((k) => k && named.has(k)));
}
