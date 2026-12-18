// MC mails: pure rules. Numbers are found by the ERP's formats (checked on the ERP copy, 7-Dec-26):
//   contract  S326Y-00019 or RC25Y-00137      MC  L126Y-00030 or SP26Y-00147      production order  P726Y-00300
// The kind of a mail is read from its words; a sample thread from the mailbox will confirm the words used.

const uniq = (xs: string[]) => [...new Set(xs)].sort();
const scan = (text: string, re: RegExp, fmt: (m: RegExpMatchArray) => string) => uniq([...text.matchAll(re)].map(fmt));

/** Contract, MC and production order nos in a text; "s326y 00019" and en dashes are read the same. */
export function numbersIn(text: string) {
  const t = text.toUpperCase();
  return {
    contractNos: [...scan(t, /\bS(\d{3})Y\s*[-–]?\s*(\d{5})\b/g, (m) => `S${m[1]}Y-${m[2]}`), ...scan(t, /\bRC(\d{2})Y\s*[-–]?\s*(\d{5})\b/g, (m) => `RC${m[1]}Y-${m[2]}`)],
    mcNos: [...scan(t, /\bL(\d{3})Y\s*[-–]?\s*(\d{5})\b/g, (m) => `L${m[1]}Y-${m[2]}`), ...scan(t, /\bSP(\d{2})Y\s*[-–]?\s*(\d{5})\b/g, (m) => `SP${m[1]}Y-${m[2]}`)],
    prodOrders: scan(t, /\bP(\d{3})Y\s*[-–]?\s*(\d{5})\b/g, (m) => `P${m[1]}Y-${m[2]}`),
    // Inspection offers O326Y-214; inspections S326D11-1 / S326111-1 (never a contract: those have Y- right after 3 digits).
    offerNos: scan(t, /\bO(\d{3})Y\s*[-–]\s*(\d{3,5})\b/g, (m) => `O${m[1]}Y-${m[2]}`),
    inspectionNos: scan(t, /\bS(\d{3}[A-Z0-9]\d{2})-(\d{1,2})\b/g, (m) => `S${m[1]}-${m[2]}`),
  };
}

export type McKind = "request" | "approval" | "finance_approval" | "marketing_approval" | "mc_reply" | "other";

const ASKS = /\b(request(ed|ing)?|kindly (issue|raise|create|approve|release)|please (issue|raise|create|approve|release)|for (your )?approval|seeking approval|pending (for )?approval|approval required|to be approved)\b/i;
const APPROVES = /\b(approved|approval (is )?(granted|given|accorded)|ok(ay)? to (proceed|issue|release)|you may (issue|proceed|release)|go ahead)\b/i;
/** Words that look like an approval but are about one still to come. */
const NOT_YET = /\b(not (yet )?approved|awaiting approval|pending (for )?approval|yet to be approved|for (your )?approval)\b/i;
const MC_WORDS = /\b(m\.?\s?c\.?|manufacturing clearance|manufacturing clarance)\b/i;

/**
 * What one mail is: an MC no. given in reply (mc_reply), an approval, a request, or other. Only mails that speak of an
 * MC, or carry an MC no., are MC mails at all.
 */
export function mcKind(subject: string, text: string, nums: ReturnType<typeof numbersIn>): McKind {
  const all = `${subject}\n${text}`;
  if (!MC_WORDS.test(all) && !nums.mcNos.length) return "other";
  // The newest part of a reply comes first: judge the words above the quoted earlier mails.
  const top = text.split(/\n\s*(on .{5,80} wrote:|-{2,}\s*original message|from:\s)/i)[0] ?? text;
  const lead = `${subject}\n${top}`;
  if (nums.mcNos.length && numbersIn(top).mcNos.length) return "mc_reply";
  if (APPROVES.test(top) && !NOT_YET.test(top)) return "approval";
  if (ASKS.test(lead) || nums.contractNos.length) return "request";
  return nums.mcNos.length ? "mc_reply" : "other";
}

export type McMailRow = { topic?: string; threadId: string; receivedAt: Date; kind: McKind; contractNos: string[]; mcNos: string[]; prodOrders: string[]; subject: string; sender: string; gmailId: string };
export type McStatus = "Requested" | "Approved" | "MC issued" | "Production order raised";
export type McRequest = {
  threadId: string;
  contractNos: string[];
  requestedAt: Date;
  approvedAt: Date | null;
  mcNos: string[];
  issuedAt: Date | null;
  prodOrders: string[]; // production orders raised against its MCs (ERP)
  status: McStatus;
  daysWaiting: number | null; // until a production order is raised: days since the request
  subject: string;
  lastMail: string; // gmail id of the newest mail of the thread
};

/**
 * One request per mail thread that names a contract. Production order raised when the ERP has a production order on one
 * of its MCs; MC issued when the thread carries an MC no. or the ERP has an MC for its contract; Approved when an
 * approval mail follows the request; else Requested. The gap between MC and production order is "MC issued".
 */
export function mcRequests(mails: McMailRow[], erpMcByContract: Map<string, string[]>, prodOrdersByMc: Map<string, string[]>, today: Date): McRequest[] {
  const threads = new Map<string, McMailRow[]>();
  for (const m of mails) if (m.kind !== "other" && (m.topic ?? "mc") === "mc") threads.set(m.threadId, [...(threads.get(m.threadId) ?? []), m]);
  const out: McRequest[] = [];
  for (const [threadId, ms] of threads) {
    ms.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
    const contractNos = uniq(ms.flatMap((m) => m.contractNos));
    if (!contractNos.length) continue;
    const first = ms.find((m) => m.kind === "request") ?? ms[0];
    const approval = ms.find((m) => m.kind === "approval" && m.receivedAt >= first.receivedAt);
    const reply = ms.find((m) => m.kind === "mc_reply");
    const mailMcs = uniq(ms.flatMap((m) => m.mcNos));
    const erpMcs = uniq(contractNos.flatMap((c) => erpMcByContract.get(c) ?? []));
    const mcNos = mailMcs.length ? mailMcs : erpMcs;
    const prodOrders = uniq(mcNos.flatMap((m) => prodOrdersByMc.get(m) ?? []));
    const status: McStatus = prodOrders.length ? "Production order raised" : mcNos.length ? "MC issued" : approval ? "Approved" : "Requested";
    out.push({
      threadId,
      contractNos,
      requestedAt: first.receivedAt,
      approvedAt: approval?.receivedAt ?? null,
      mcNos,
      issuedAt: reply?.receivedAt ?? null,
      prodOrders,
      status,
      daysWaiting: status === "Production order raised" ? null : Math.max(0, Math.floor((today.getTime() - first.receivedAt.getTime()) / 86_400_000)),
      subject: first.subject,
      lastMail: ms[ms.length - 1].gmailId,
    });
  }
  return out.sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime());
}

/** MCs in the ERP with no production order yet: the gap from the ERP side, whether or not a mail was found. */
export function mcsWithoutProdOrder(mcs: { mcNo: string; contractNo: string | null }[], prodOrdersByMc: Map<string, string[]>) {
  const seen = new Map<string, string | null>();
  for (const m of mcs) if (!prodOrdersByMc.get(m.mcNo)?.length && !seen.has(m.mcNo)) seen.set(m.mcNo, m.contractNo);
  return [...seen].map(([mcNo, contractNo]) => ({ mcNo, contractNo })).sort((a, b) => a.mcNo.localeCompare(b.mcNo));
}
