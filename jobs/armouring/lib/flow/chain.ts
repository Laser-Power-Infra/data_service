// Business Flow – Phase A golden thread (pure; tests/flow/chain.test.ts). Baseline: docs/Business Flow Dashboard –
// Baseline Configuration.md (MD, 09-Dec-26).
//
// Links (document number "dori"):
//   tender VRNO (TM..)      ↔ quotation TENDER_VRNO ↔ contract TENDER_VRNO
//   tender ref. no. (GEM/…) ↔ ERP tender TENDER REFNO ↔ enquiry tenderRefNo
//   enquiry docket (ENQ-…)  ↔ the enquiry row's quotation no. / contract no.
//   quotation QUOTATION_NO  ↔ contract QUOTATION_NO (+ QUOTATION_SLNO, else the same item code)
//   contract line           ↔ the MC / production order chain already in the app (sales_mc_lines, sales_prod_orders)
//
// One item per document line, built from the furthest stage back: every contract line is an item; a quotation line no
// contract line came from is an item; an enquiry no quotation / contract line reached is an item; a tender nothing
// reached is an item. Rule 1: each item has exactly one current stage, else it is red ("none" / "two").
// Lost tenders and enquiries are kept (win/loss review), marked lost, never dropped.
import { docketKey } from "./sources/terminal.ts";
import type { ContractLine, EnquiryRow, QuotationLine, TenderRow } from "./types.ts";

/** A docket in any written form ("ENQ-20799-25-26", "ENQ 20799", the tender dashboard's bare "20799") → "ENQ-20799". */
export const docketOf = (s: string | null | undefined) => docketKey(s) ?? norm(s);

export const FLOW_STAGES = [
  { id: "tender", no: 0, name: "Tender" },
  { id: "enquiry", no: 1, name: "Enquiry" },
  { id: "quotation", no: 2, name: "Quotation" },
  { id: "contract", no: 3, name: "Sales Contract" },
  { id: "mc", no: 4, name: "MC" },
  { id: "prodOrder", no: 5, name: "Production Order" },
] as const;
export type FlowStage = (typeof FLOW_STAGES)[number]["id"];

/** Open MC line (sales_mc_lines, synced by lib/sales/sync.ts). */
export type McRef = { mcNo: string; slno: number; contractNo: string | null; itemCode: string; qty: number };
/** Production order → MC → contract link (sales_prod_orders). */
export type ProdOrderRef = { prodOrder: string; mcNo: string; contractNo: string; fgItemCode: string };
/**
 * Open contract line as the SFG Data API gives it (sales_contract_lines, synced by lib/sales/sync.ts): THE live source
 * for contracts in hand and their execution progress (Puja, 10-Dec-26). CONT DUMP covers history and closed lines.
 */
export type LiveLine = {
  contractNo: string;
  slno: number;
  contractDate: string | null; // yyyy-mm-dd
  accCode: string | null;
  party: string | null;
  poNo: string | null;
  quotationNo: string | null;
  tenderNo: string | null;
  owner: string | null; // EMP_NAME (marketing)
  itemCode: string;
  itemName: string | null;
  um: string | null;
  rate: number | null;
  qtyOrdered: number;
  qtyOffered: number;
  qtyInspected: number;
  qtyDi: number;
  qtyBilled: number;
};

export type ChainInput = {
  tenders: TenderRow[];
  enquiries: EnquiryRow[];
  quotations: QuotationLine[];
  contracts: ContractLine[];
  mcs?: McRef[];
  prodOrders?: ProdOrderRef[];
  live?: LiveLine[];
  /**
   * Quotation validity (settings flow_quotation_open_days, MD to give): a quotation older than this with no contract is
   * kept but closed ("lapsed", like lost). Null = every quotation without a contract stays open at Stage 2.
   */
  quotationOpenDays?: number | null;
  today?: string; // yyyy-mm-dd, with quotationOpenDays
};

export type LeakKind = "scQty" | "erpViews" | "mcOverSc" | "execution";
/** A quantity that does not add up between two stages / two sources (baseline "Leak checks"). */
export type Leak = {
  kind: LeakKind;
  contractNo: string;
  slno: number;
  itemCode: string | null;
  itemName: string | null;
  expected: number;
  found: number;
  diff: number; // found − expected
  why: string;
  owner: string | null;
};

export type UnlinkedKind =
  | "quotationNoTenderOrEnquiry" // quotation with neither a tender VRNO nor an enquiry docket pointing at it
  | "contractNoQuotation" // contract line without a quotation no.
  | "contractQuotationMissing" // contract line's quotation no. is not in QTN DUMP
  | "tenderMissing" // a quotation / contract line names a tender VRNO that is not in TENDER DUMP
  | "enquiryQuotationMissing" // enquiry names a quotation no. that is not in QTN DUMP
  | "enquiryContractMissing" // enquiry names a contract no. that is not in CONT DUMP
  | "threadMismatch" // two documents of one item name different tenders
  | "quotationPending" // tender participated (Post), not lost, no quotation yet ("Quotation Pending", Stage 2 gap)
  | "sourceMismatch"; // CONT DUMP and the live SFG line disagree on a document no. / item (baseline rule 5)
export type Unlinked = { kind: UnlinkedKind; key: string; doc: string; ref: string | null; why: string };

export type ChainItem = {
  key: string; // SC:<contract>/<slno> | QT:<quotation>/<slno> | ENQ:<docket> | TM:<vrno>
  title: string | null; // item / tender description
  party: string | null;
  stage: FlowStage | null; // current stage; null = on no stage (red)
  stageFlag: "none" | "two" | null; // rule 1 broken
  stageWhy: string | null;
  lost: boolean;
  lostWhy: string | null;
  red: boolean; // stage flag or a leak (a lost item is not red unless its stage is in doubt)
  value: number | null; // Rs: contract value, else quotation value
  tender: TenderRow | null;
  enquiry: EnquiryRow | null;
  otherEnquiries: string[]; // more dockets pointing at the same quotation / contract
  quotationLines: QuotationLine[];
  contractLines: ContractLine[];
  live: LiveLine | null; // the live SFG line of a contract item (preferred for qty and progress)
  contractSource: "both" | "contDump" | "live" | null; // where the contract line was found
  mcs: McRef[];
  prodOrders: ProdOrderRef[];
  leaks: Leak[];
};

export type StageCount = { items: number; red: number; lost: number; value: number };
export type StageCounts = Record<FlowStage, StageCount> & { none: StageCount };

const EPS = 0.01;

/** Upper-case, trimmed, inner spaces removed: "gem/2026/b/ 123" and "GEM/2026/B/123" are one number. */
export const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, "").toUpperCase() || null;

/** Every document number written in one cell ("LQ26Y-00749, LQ26Y-00750" / "… & …"). "0" is the ERP's blank. */
export function refs(s: string | null | undefined): string[] {
  return [...new Set((s ?? "").split(/[\s,;&+]+|\bAND\b/i).map((t) => t.trim().toUpperCase()).filter((t) => t.length >= 4 && t !== "0"))];
}

const lineKey = (no: string, slno: number) => `${norm(no)}/${slno}`;
const multi = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
};

/** Lost for the win/loss review: ERP/dashboard result says not won, we did not take part, or the terminal says Lost. */
export function lostOf(tender: TenderRow | null, enquiry: EnquiryRow | null): string | null {
  if (tender?.won === false) return `Tender ${tender.tenderVrno} not won`;
  if (tender?.participation === "Not participated") return `Tender ${tender.tenderVrno} not participated${tender.participationReason ? ` (${tender.participationReason})` : ""}`;
  if (enquiry && /\blost\b/i.test(enquiry.lostOrScope ?? "")) return `Enquiry ${enquiry.docketNo} marked Lost`;
  return null;
}

/** Stage 3 leak checks for one contract line: SC qty = MC made + MC balance + cancelled, and CONT DUMP vs open contract view. */
export function contractLeaks(c: ContractLine, open: LiveLine | undefined, owner: string | null): Leak[] {
  const out: Leak[] = [];
  const base = { contractNo: c.contractNo, slno: c.slno, itemCode: c.itemCode, itemName: c.itemName, owner };
  // CONT DUMP's CONTRACT_QTY is already net of cancellation (checked 10-Dec-26: contract = MC made + balance on 7,250 of
  // 7,281 lines), so the baseline's "SC qty = MC made + MC balance + cancelled" reads: ordered (net + cancelled) =
  // MC made + MC balance + cancelled.
  if (c.contractQty !== null && c.mfgClearanceQty !== null && c.balance !== null) {
    const cancelled = c.cancelledQty ?? 0;
    const ordered = c.contractQty + cancelled;
    const found = c.mfgClearanceQty + c.balance + cancelled;
    if (Math.abs(found - ordered) > EPS)
      out.push({
        ...base,
        kind: "scQty",
        expected: ordered,
        found,
        diff: found - ordered,
        why: `SC qty ${fmt(ordered)} (net ${fmt(c.contractQty)} + cancelled ${fmt(cancelled)}) ≠ MC made ${fmt(c.mfgClearanceQty)} + MC balance ${fmt(c.balance)} + cancelled ${fmt(cancelled)}`,
      });
  }
  if (open) {
    // Live progress cannot run ahead of the order: offered ≥ inspected ≥ DI ≥ billed, none above the ordered qty.
    const steps: [string, number][] = [["ordered", open.qtyOrdered], ["offered", open.qtyOffered], ["inspected", open.qtyInspected], ["DI", open.qtyDi], ["billed", open.qtyBilled]];
    for (let i = 1; i < steps.length; i++)
      if (steps[i][1] - steps[i - 1][1] > EPS)
        out.push({ ...base, kind: "execution", expected: steps[i - 1][1], found: steps[i][1], diff: steps[i][1] - steps[i - 1][1], why: `Live qty ${steps[i][0]} ${fmt(steps[i][1])} is more than ${steps[i - 1][0]} ${fmt(steps[i - 1][1])}` });
  }
  if (open && c.contractQty !== null) {
    const net = c.contractQty;
    if (Math.abs(open.qtyOrdered - net) > EPS)
      out.push({
        ...base,
        kind: "erpViews",
        expected: net,
        found: open.qtyOrdered,
        diff: open.qtyOrdered - net,
        why: `CONT DUMP net qty ${fmt(net)} ≠ open contract qty ${fmt(open.qtyOrdered)} (SFG Data API)`,
      });
  }
  return out;
}

const fmt = (n: number) => String(Math.round(n * 1000) / 1000);

/** The golden thread: one chain per item, its current stage, and what is unlinked. */
export function buildChain(input: ChainInput): { items: ChainItem[]; unlinked: Unlinked[]; leaks: Leak[] } {
  const { tenders, enquiries, quotations, contracts } = input;
  const mcs = input.mcs ?? [];
  const prodOrders = input.prodOrders ?? [];

  const tenderByVrno = new Map(tenders.map((t) => [norm(t.tenderVrno)!, t]));
  const tenderByRef = new Map<string, TenderRow>();
  for (const t of tenders) if (norm(t.tenderRefNo) && !tenderByRef.has(norm(t.tenderRefNo)!)) tenderByRef.set(norm(t.tenderRefNo)!, t);
  // The Tender Executive Dashboard's own links (primary): docket no. → Stage 1, contract no. / LOI-PO no. → Stage 3.
  const tenderByDocket = new Map<string, TenderRow[]>();
  const tenderByContract = new Map<string, TenderRow[]>();
  const tenderByLoi = new Map<string, TenderRow[]>();
  for (const t of tenders) {
    const dk = docketOf(t.docketNo);
    if (dk) multi(tenderByDocket, dk, t);
    for (const r of refs(t.contractNo)) multi(tenderByContract, r, t);
    if (norm(t.loiPoNo)) multi(tenderByLoi, norm(t.loiPoNo)!, t);
  }

  const qByNo = new Map<string, QuotationLine[]>();
  const qByLine = new Map<string, QuotationLine>();
  for (const q of quotations) {
    multi(qByNo, norm(q.quotationNo)!, q);
    qByLine.set(lineKey(q.quotationNo, q.slno), q);
  }

  // Enquiries reachable by the quotation / contract numbers written on them (active ones before lost / doubtful ones).
  const enqByQuote = new Map<string, EnquiryRow[]>();
  const enqByContract = new Map<string, EnquiryRow[]>();
  for (const e of enquiries) {
    for (const r of refs(e.quotationNo)) multi(enqByQuote, r, e);
    for (const r of refs(e.contractNo)) multi(enqByContract, r, e);
  }
  const enquiriesOf = (quotationNo: string | null, contractNo: string | null) => {
    const found = new Map<string, EnquiryRow>();
    for (const e of enqByContract.get(norm(contractNo) ?? "") ?? []) found.set(e.docketNo, e);
    for (const e of enqByQuote.get(norm(quotationNo) ?? "") ?? []) found.set(e.docketNo, e);
    const all = [...found.values()].sort((a, b) => Number(a.needsHuman) - Number(b.needsHuman) || (a.docketNo < b.docketNo ? -1 : 1));
    return { enquiry: all[0] ?? null, others: all.slice(1).map((e) => e.docketNo) };
  };

  const mcsByLine = new Map<string, McRef[]>();
  for (const m of mcs) if (m.contractNo) multi(mcsByLine, `${norm(m.contractNo)}|${m.itemCode}`, m);
  const openByLine = new Map((input.live ?? []).map((o) => [lineKey(o.contractNo, o.slno), o]));
  const inDump = new Set(contracts.map((c) => lineKey(c.contractNo, c.slno)));
  const allContracts = contractsOf(input);
  const cByNo = new Map<string, ContractLine[]>();
  for (const c of allContracts) multi(cByNo, norm(c.contractNo)!, c);

  const usedTenders = new Set<string>();
  const quotedTenders = new Set<string>();
  const usedEnquiries = new Set<string>();
  const usedQuotes = new Set<string>();
  const items: ChainItem[] = [];
  const unlinked: Unlinked[] = [];
  const leaks: Leak[] = [];

  /**
   * The tender of one item. Primary: the tender dashboard's docket / contract / LOI-PO links. Second source: the ERP
   * TENDER_VRNO on the quotation / contract line, then the tender ref. no. on the enquiry. Differences are flagged.
   */
  const tenderFor = (doc: string, key: string, link: { docket?: string | null; contractNo?: string | null; loiPoNo?: string | null }, vrnos: (string | null)[], refNo: string | null) => {
    const dash = dedupe(
      [...(tenderByDocket.get(docketOf(link.docket) ?? "") ?? []), ...(tenderByContract.get(norm(link.contractNo) ?? "") ?? []), ...(tenderByLoi.get(norm(link.loiPoNo) ?? "") ?? [])],
      (t) => norm(t.tenderVrno)!,
    );
    const named = [...new Set(vrnos.map(norm).filter((v): v is string => !!v))];
    if (named.length > 1) unlinked.push({ kind: "threadMismatch", key, doc, ref: named.join(" / "), why: `Documents of ${doc} name different tenders: ${named.join(", ")}` });
    if (dash.length > 1) unlinked.push({ kind: "threadMismatch", key, doc, ref: dash.map((t) => t.tenderVrno).join(" / "), why: `Tender dashboard links ${doc} to more than one tender: ${dash.map((t) => t.tenderRefNo ?? t.tenderVrno).join(", ")}` });
    const erp = named.map((v) => tenderByVrno.get(v)).find((t) => !!t) ?? null;
    if (named.length && !erp) unlinked.push({ kind: "tenderMissing", key, doc, ref: named[0], why: `Tender ${named[0]} is not in TENDER DUMP` });
    const primary = dash[0] ?? null;
    if (primary && named.length && !named.includes(norm(primary.tenderVrno)!) && !(erp && norm(erp.tenderRefNo) && norm(erp.tenderRefNo) === norm(primary.tenderRefNo)))
      unlinked.push({ kind: "sourceMismatch", key, doc, ref: `${primary.tenderRefNo ?? primary.tenderVrno} / ${named.join(", ")}`, why: `Tender dashboard links ${doc} to ${primary.tenderRefNo ?? primary.tenderVrno}; ERP names ${named.join(", ")}` });
    return primary ?? erp ?? ((norm(refNo) && tenderByRef.get(norm(refNo)!)) || null);
  };

  // ── Stage 3+: every contract line ──
  // MC qty is per contract + item; compared once per contract + item against the lines of that item.
  const mcChecked = new Set<string>();
  for (const c of allContracts) {
    const key = `SC:${c.contractNo}/${c.slno}`;
    const open = openByLine.get(lineKey(c.contractNo, c.slno));
    const fromDump = inDump.has(lineKey(c.contractNo, c.slno));
    if (open && fromDump) {
      const differ = (what: string, a: string | null, b: string | null) => {
        if (norm(a) && norm(b) && norm(a) !== norm(b)) unlinked.push({ kind: "sourceMismatch", key, doc: `${c.contractNo}/${c.slno}`, ref: `${a} / ${b}`, why: `${what}: CONT DUMP ${a}, live SFG ${b}` });
      };
      differ("Quotation no.", c.quotationNo, open.quotationNo);
      differ("Tender no.", c.tenderVrno, open.tenderNo);
      differ("Item code", c.itemCode, open.itemCode);
      differ("LOI / PO no.", c.partyOrderNo, open.poNo);
      const differN = (what: string, a: number | null, b: number | null) => {
        if (a !== null && b !== null && Math.abs(a - b) > EPS) unlinked.push({ kind: "sourceMismatch", key, doc: `${c.contractNo}/${c.slno}`, ref: `${fmt(a)} / ${fmt(b)}`, why: `${what}: CONT DUMP ${fmt(a)}, live SFG ${fmt(b)}` });
      };
      differN("Rate", c.rate, open.rate);
      differN("Invoiced qty", c.invoiceQty, open.qtyBilled);
    }
    let qLines: QuotationLine[] = [];
    if (!norm(c.quotationNo)) unlinked.push({ kind: "contractNoQuotation", key, doc: `${c.contractNo}/${c.slno}`, ref: null, why: "Contract line has no quotation no." });
    else {
      const exact = c.quotationSlno !== null ? qByLine.get(lineKey(c.quotationNo!, c.quotationSlno)) : undefined;
      const all = qByNo.get(norm(c.quotationNo)!) ?? [];
      const q = exact ?? all.find((l) => l.itemCode && l.itemCode === c.itemCode);
      if (q) qLines = [q];
      if (!all.length) unlinked.push({ kind: "contractQuotationMissing", key, doc: `${c.contractNo}/${c.slno}`, ref: c.quotationNo, why: `Quotation ${c.quotationNo} is not in QTN DUMP` });
    }
    for (const q of qLines) usedQuotes.add(lineKey(q.quotationNo, q.slno));
    const { enquiry, others } = enquiriesOf(c.quotationNo, c.contractNo);
    if (enquiry) usedEnquiries.add(enquiry.docketNo);
    for (const d of others) usedEnquiries.add(d);
    const tender = tenderFor(`${c.contractNo}/${c.slno}`, key, { docket: enquiry?.docketNo, contractNo: c.contractNo, loiPoNo: c.partyOrderNo }, [c.tenderVrno, ...qLines.map((q) => q.tenderVrno)], enquiry?.tenderRefNo ?? null);
    if (tender) usedTenders.add(norm(tender.tenderVrno)!);
    if (tender && qLines.length) quotedTenders.add(norm(tender.tenderVrno)!);

    const lineMcs = c.itemCode ? (mcsByLine.get(`${norm(c.contractNo)}|${c.itemCode}`) ?? []) : [];
    const mcNos = new Set(lineMcs.map((m) => m.mcNo));
    const lineProd = dedupe(
      prodOrders.filter((p) => p.fgItemCode === c.itemCode && (norm(p.contractNo) === norm(c.contractNo) || mcNos.has(p.mcNo))),
      (p) => p.prodOrder,
    );
    const owner = open?.owner ?? enquiry?.accountHolder ?? null;
    const lineLeaks = contractLeaks(c, open, owner);
    const mcKey = `${norm(c.contractNo)}|${c.itemCode}`;
    if (lineMcs.length && !mcChecked.has(mcKey)) {
      mcChecked.add(mcKey);
      const sameItem = cByNo.get(norm(c.contractNo)!)!.filter((l) => l.itemCode === c.itemCode);
      const net = sameItem.reduce((s, l) => s + (l.contractQty ?? 0), 0);
      const mcQty = lineMcs.reduce((s, m) => s + m.qty, 0);
      if (sameItem.every((l) => l.contractQty !== null) && mcQty - net > EPS)
        lineLeaks.push({
          kind: "mcOverSc",
          contractNo: c.contractNo,
          slno: c.slno,
          itemCode: c.itemCode,
          itemName: c.itemName,
          owner,
          expected: net,
          found: mcQty,
          diff: mcQty - net,
          why: `Open MC qty ${fmt(mcQty)} is more than the SC net qty ${fmt(net)} of item ${c.itemCode}`,
        });
    }
    leaks.push(...lineLeaks);

    const proven: FlowStage = lineProd.length ? "prodOrder" : lineMcs.length ? "mc" : "contract";
    const lostWhy = lostOf(tender, enquiry);
    items.push(
      finish({
        key,
        title: c.itemName,
        party: open?.party ?? qLines[0]?.client ?? enquiry?.party ?? tender?.customer ?? c.customerCode,
        stage: proven,
        stageFlag: lostWhy ? "two" : null,
        stageWhy: lostWhy ? `${lostWhy}, but Sales Contract ${c.contractNo} exists` : null,
        lost: !!lostWhy,
        lostWhy,
        value: c.value ?? (open?.rate != null ? open.rate * open.qtyOrdered : null) ?? qLines[0]?.value ?? null,
        tender,
        enquiry,
        otherEnquiries: others,
        quotationLines: qLines,
        contractLines: [c],
        live: open ?? null,
        contractSource: open && fromDump ? "both" : fromDump ? "contDump" : "live",
        mcs: lineMcs,
        prodOrders: lineProd,
        leaks: lineLeaks,
      }),
    );
  }

  // ── Stage 2: quotation lines no contract line came from ──
  const quoted = new Set<string>(); // quotation numbers that are items, for the "no tender / enquiry" list
  for (const q of quotations) {
    if (usedQuotes.has(lineKey(q.quotationNo, q.slno))) continue;
    const key = `QT:${q.quotationNo}/${q.slno}`;
    const { enquiry, others } = enquiriesOf(q.quotationNo, null);
    if (enquiry) usedEnquiries.add(enquiry.docketNo);
    for (const d of others) usedEnquiries.add(d);
    const tender = tenderFor(`${q.quotationNo}/${q.slno}`, key, { docket: enquiry?.docketNo }, [q.tenderVrno], enquiry?.tenderRefNo ?? null);
    if (tender) usedTenders.add(norm(tender.tenderVrno)!);
    if (tender) quotedTenders.add(norm(tender.tenderVrno)!);
    if (!tender && !enquiry && !quoted.has(norm(q.quotationNo)!))
      unlinked.push({ kind: "quotationNoTenderOrEnquiry", key, doc: q.quotationNo, ref: null, why: `Quotation ${q.quotationNo} has no tender and no enquiry docket` });
    quoted.add(norm(q.quotationNo)!);

    const why: string[] = [];
    const claimed = refs(q.contractNo).filter((r) => !cByNo.has(r));
    if (claimed.length) why.push(`QTN DUMP says contract ${claimed.join(", ")}, which is not in CONT DUMP`);
    const enqClaim = enquiry ? refs(enquiry.contractNo).filter((r) => !cByNo.has(r)) : [];
    if (enqClaim.length) why.push(`Enquiry ${enquiry!.docketNo} says contract ${enqClaim.join(", ")}, which is not in CONT DUMP`);
    const age = input.quotationOpenDays != null && input.today && q.quotationDate ? (Date.parse(`${input.today}T00:00:00Z`) - Date.parse(`${q.quotationDate.slice(0, 10)}T00:00:00Z`)) / 86_400_000 : null;
    const lapsed = age !== null && age > input.quotationOpenDays! ? `Quotation ${q.quotationNo} lapsed: ${Math.floor(age)} days without a contract (validity ${input.quotationOpenDays} days)` : null;
    const closedErp = /CLOSED PERMANENTLY/i.test(q.closed ?? "") ? `Quotation ${q.quotationNo} closed permanently in ERP` : null;
    const lostWhy = lostOf(tender, enquiry) ?? closedErp ?? lapsed;
    items.push(
      finish({
        key,
        title: q.itemName ?? q.projectName,
        party: q.client ?? enquiry?.party ?? tender?.customer ?? null,
        stage: "quotation",
        stageFlag: why.length ? "two" : null,
        stageWhy: why.join("; ") || null,
        lost: !!lostWhy,
        lostWhy,
        value: q.value,
        tender,
        enquiry,
        otherEnquiries: others,
        quotationLines: [q],
        contractLines: [],
        live: null,
        contractSource: null,
        mcs: [],
        prodOrders: [],
        leaks: [],
      }),
    );
  }

  // ── Stage 1: enquiries no quotation / contract line reached ──
  for (const e of enquiries) {
    if (usedEnquiries.has(e.docketNo)) continue;
    const key = `ENQ:${e.docketNo}`;
    const tender = (tenderByDocket.get(docketOf(e.docketNo) ?? "") ?? [])[0] ?? ((norm(e.tenderRefNo) && tenderByRef.get(norm(e.tenderRefNo)!)) || null);
    if (tender) usedTenders.add(norm(tender.tenderVrno)!);
    const why: string[] = [];
    const qMissing = refs(e.quotationNo).filter((r) => !qByNo.has(r));
    const cMissing = refs(e.contractNo).filter((r) => !cByNo.has(r));
    for (const r of qMissing) unlinked.push({ kind: "enquiryQuotationMissing", key, doc: e.docketNo, ref: r, why: `Enquiry names quotation ${r}, which is not in QTN DUMP` });
    for (const r of cMissing) unlinked.push({ kind: "enquiryContractMissing", key, doc: e.docketNo, ref: r, why: `Enquiry names contract ${r}, which is not in CONT DUMP` });
    if (qMissing.length) why.push(`Terminal says quotation ${qMissing.join(", ")}, which is not in QTN DUMP`);
    if (cMissing.length) why.push(`Terminal says contract ${cMissing.join(", ")}, which is not in CONT DUMP`);
    const lostWhy = lostOf(tender, e);
    const waits = e.needsHuman;
    items.push(
      finish({
        key,
        title: e.item ?? e.emailSubject,
        party: e.party,
        // A doubtful mail is not an enquiry yet: on no stage until a person decides.
        stage: waits ? null : "enquiry",
        stageFlag: waits ? "none" : why.length ? "two" : null,
        stageWhy: waits ? `Waits for a person: ${e.needsHumanWhy ?? "doubtful enquiry mail"}` : why.join("; ") || null,
        lost: !!lostWhy,
        lostWhy,
        value: e.cvaValue,
        tender,
        enquiry: e,
        otherEnquiries: [],
        quotationLines: [],
        contractLines: [],
        live: null,
        contractSource: null,
        mcs: [],
        prodOrders: [],
        leaks: [],
      }),
    );
  }

  // ── Stage 0: tenders nothing reached ──
  for (const t of tenders) {
    // "Quotation Pending" (tender dashboard): participated, not lost, but no quotation reached this tender (Stage 2 gap).
    if (t.participation === "Post" && t.won !== false && !quotedTenders.has(norm(t.tenderVrno)!))
      unlinked.push({ kind: "quotationPending", key: `TM:${t.tenderVrno}`, doc: t.tenderRefNo ?? t.tenderVrno, ref: t.docketNo ?? null, why: "Participated, but no quotation for this tender yet" });
    if (usedTenders.has(norm(t.tenderVrno)!)) continue;
    const lostWhy = lostOf(t, null);
    items.push(
      finish({
        key: `TM:${t.tenderVrno}`,
        title: t.description,
        party: t.customer ?? t.utility,
        stage: "tender",
        stageFlag: null,
        stageWhy: null,
        lost: !!lostWhy,
        lostWhy,
        value: t.maxQtnLakh !== null ? t.maxQtnLakh * 100_000 : null,
        tender: t,
        enquiry: null,
        otherEnquiries: [],
        quotationLines: [],
        contractLines: [],
        live: null,
        contractSource: null,
        mcs: [],
        prodOrders: [],
        leaks: [],
      }),
    );
  }

  return { items, unlinked, leaks };
}

/** CONT DUMP lines plus the open lines the CONT DUMP copy does not have yet (taken from the live SFG source). */
export function contractsOf(input: Pick<ChainInput, "contracts" | "live">): ContractLine[] {
  const inDump = new Set(input.contracts.map((c) => lineKey(c.contractNo, c.slno)));
  return [...input.contracts, ...(input.live ?? []).filter((o) => !inDump.has(lineKey(o.contractNo, o.slno))).map(fromLive)];
}

/** A live SFG line as a contract line (qty ordered is net of cancellation; MC made / balance are not in the live view). */
export function fromLive(o: LiveLine): ContractLine {
  return {
    contractNo: o.contractNo,
    slno: o.slno,
    contractDate: o.contractDate,
    customerCode: o.accCode,
    itemCode: o.itemCode,
    itemName: o.itemName,
    partyOrderNo: o.poNo,
    partyOrderDate: null,
    quotationNo: o.quotationNo,
    quotationSlno: null,
    tenderVrno: o.tenderNo,
    um: o.um,
    rate: o.rate,
    contractQty: o.qtyOrdered, // net of cancellation, like CONT DUMP
    cancelledQty: null,
    invoiceQty: o.qtyBilled,
    mfgClearanceQty: null,
    balance: null,
    value: o.rate != null ? o.rate * o.qtyOrdered : null,
  };
}

function finish(i: Omit<ChainItem, "red">): ChainItem {
  return { ...i, red: i.stageFlag !== null || i.leaks.length > 0 };
}

const dedupe = <T>(xs: T[], k: (x: T) => string) => [...new Map(xs.map((x) => [k(x), x])).values()];

/** Items, red, lost and Rs per current stage; `none` holds items on no stage. Lost items count under their stage's `lost` only. */
export function stageCounts(items: ChainItem[]): StageCounts {
  const zero = (): StageCount => ({ items: 0, red: 0, lost: 0, value: 0 });
  const out = Object.fromEntries([...FLOW_STAGES.map((s) => [s.id, zero()]), ["none", zero()]]) as StageCounts;
  for (const i of items) {
    const c = out[i.stage ?? "none"];
    if (i.lost) c.lost++;
    else {
      c.items++;
      c.value += i.value ?? 0;
    }
    if (i.red) c.red++;
  }
  return out;
}

/** Items whose documents carry `key`: the item key itself or any document number on its chain. */
export function itemsFor(items: ChainItem[], key: string): ChainItem[] {
  const k = norm(key);
  if (!k) return [];
  const direct = items.filter((i) => norm(i.key) === k);
  if (direct.length) return direct;
  const d = docketKey(key);
  return items.filter((i) => {
    const n = chainNumbers(i);
    return n.has(k) || (!!d && n.has(d));
  });
}

/** Every document number on one item's chain (normalised). */
export function chainNumbers(i: ChainItem): Set<string> {
  const s = new Set<string>();
  const add = (v: string | null | undefined) => {
    const n = norm(v);
    if (n) s.add(n);
  };
  add(i.tender?.tenderVrno);
  add(i.tender?.tenderRefNo);
  add(i.tender?.docketNo);
  add(i.tender?.contractNo);
  add(i.tender?.loiPoNo);
  add(i.enquiry?.docketNo);
  add(docketOf(i.enquiry?.docketNo));
  add(docketOf(i.tender?.docketNo));
  add(i.enquiry?.tenderRefNo);
  for (const d of i.otherEnquiries) [d, docketOf(d)].forEach(add);
  for (const q of i.quotationLines) [q.quotationNo, q.tenderVrno, q.enquiryNo].forEach(add);
  for (const c of i.contractLines) [c.contractNo, c.quotationNo, c.tenderVrno, c.partyOrderNo].forEach(add);
  for (const m of i.mcs) add(m.mcNo);
  for (const p of i.prodOrders) add(p.prodOrder);
  return s;
}
