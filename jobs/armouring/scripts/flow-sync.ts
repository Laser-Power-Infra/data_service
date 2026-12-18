// npm run flow:sync — Business Flow Phase A sync. Runs on the office LAN machine (the Tender Executive Dashboard, the
// SFG Data API and the terminal are LAN only; Vercel never calls the LAN):
//   node --env-file=.env.local scripts/flow-sync.ts [source …]
// Reads each source through its read-only adapter (lib/flow/sources/*) and stores it in the app's flow_* tables
// (lib/flow/store.ts): upsert by key, every change logged, rows that disappear kept with gone_at. Each source stands
// alone: a source whose adapter is missing or whose read fails gets a run with the problem and keeps its last good rows;
// the others go on. One summary line per source. Exit code 1 when any source had a problem.
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../lib/generated/prisma/client.ts";
import { storeSource, STORE_SOURCES, type ContractPlanRow, type MailKeyType, type MailTrailRow, type QuotedCostRow, type RmRateRow, type StaffRow, type StoreResult, type StoreSource } from "../lib/flow/store.ts";
import type { EnquiryRow, TenderRow } from "../lib/flow/types.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}

const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL }) });

/** Imports an adapter module; a missing one (AUTO-CONNECT not done yet) becomes a problem for that source only. */
async function adapter<T>(file: string): Promise<T> {
  try {
    return (await import(new URL(`../lib/flow/sources/${file}`, import.meta.url).href)) as T;
  } catch (e) {
    throw new Error(`Adapter lib/flow/sources/${file} could not be loaded: ${e instanceof Error ? e.message : String(e)}`);
  }
}
const pct = (v: number | null | undefined) => (v === null || v === undefined ? null : Math.round(v * 10000) / 100);
const day = (v: string | null | undefined) => /^(\d{4}-\d{2}-\d{2})/.exec(v ?? "")?.[1] ?? null;

type ErpDumps = typeof import("../lib/flow/sources/erp-dumps.ts");
type TenderDash = typeof import("../lib/flow/sources/tender-dashboard.ts");
type MailTrail = typeof import("../lib/flow/sources/mail-trail.ts");
type ContractCost = typeof import("../lib/flow/sources/contract-cost.ts");
type Employees = typeof import("../lib/flow/sources/employees.ts");
type EnquiryMail = typeof import("../lib/flow/sources/enquiry-mail.ts");

/** Each source: read it (throw = problem), and whether the read is partial (no gone marking). */
const READERS: Record<StoreSource, () => Promise<{ rows: unknown[]; partial?: boolean; note?: string }>> = {
  erpTenders: async () => ({ rows: await (await adapter<ErpDumps>("erp-dumps.ts")).readErpTenders() }),
  erpQuotations: async () => ({ rows: await (await adapter<ErpDumps>("erp-dumps.ts")).readErpQuotationLines() }),
  erpContracts: async () => ({ rows: await (await adapter<ErpDumps>("erp-dumps.ts")).readErpContractLines() }),

  // Tender Executive Dashboard: the executive register (+ EMD register) as Stage 0 fields; matched to the ERP tender by
  // VRNO, else by tender ref. no. (lib/flow/store.ts), else kept under REF:<ref no.>.
  tenderDashboard: async () => {
    const t = await adapter<TenderDash>("tender-dashboard.ts");
    const [exec, emd] = await Promise.all([t.readExecutiveTenders(), t.readEmdRegister().catch(() => [])]);
    const emdOf = new Map<string, (typeof emd)[number]>();
    for (const m of emd) for (const k of [m.tenderVrno, m.docketNo]) if (k) emdOf.set(k, m);
    const rows = exec.map((e): Partial<TenderRow> & { tenderVrno: string } => {
      const patch = t.executiveToTenderPatch(e);
      const m = (e.tenderVrno && emdOf.get(e.tenderVrno)) || (e.docketNo && emdOf.get(e.docketNo)) || null;
      return {
        tenderVrno: e.tenderVrno ?? "",
        tenderRefNo: e.refNo,
        customer: e.client,
        description: e.description,
        tenderType: e.typeOfTender,
        dueDate: e.lastDate,
        bidSubmitted: e.submittedDate,
        ...patch,
        emd: patch.emd ?? (m ? { emd: m.emdAmount === null ? null : String(m.emdAmount), bg: m.bgNo, utr: m.chequeDdNo } : null),
        docketNo: e.docketNo,
        loiPoNo: e.loiPoNoAndDate,
        diffPct: pct(e.diffFromL1Pct),
        deadline: e.lastDate,
        extra: { registerId: e.id, status: e.status, openingDate: e.openingDate, diffFromL2Pct: pct(e.diffFromL2Pct), reverseAuction: e.reverseAuction, emdRefund: m?.refundStatus ?? null, updatedAt: e.updatedAt },
      };
    });
    return { rows };
  },

  // Stage 1. The one place to switch the enquiry source: lib/flow/sources/enquiries.ts exporting
  // readEnquiries(): Promise<EnquiryRow[]> (today the terminal has no readable API; the office-app database on the office
  // server replaces Smartsheet once IT gives read-only access). New enquiry mails since the last good run are added too
  // (needsHuman with the reason when doubtful). No Smartsheet is read anywhere.
  enquiries: async () => {
    let full: EnquiryRow[] | null = null;
    let fullProblem: string | null = null;
    try {
      const e = await adapter<{ readEnquiries?: () => Promise<EnquiryRow[]> }>("enquiries.ts");
      if (typeof e.readEnquiries !== "function") throw new Error("lib/flow/sources/enquiries.ts has no readEnquiries()");
      full = await e.readEnquiries();
    } catch (e) {
      fullProblem = e instanceof Error ? e.message : String(e);
    }
    let mails: EnquiryRow[] = [];
    let mailNote = "enquiry mailbox not configured (FLOW_ENQUIRY_MAILBOX)";
    if (process.env.FLOW_ENQUIRY_MAILBOX?.trim()) {
      const m = await adapter<EnquiryMail>("enquiry-mail.ts");
      const known = await db.flowEnquiry.findMany({ select: { docketNo: true, emailSubject: true, tenderRefNo: true } });
      const last = await db.flowSyncRun.findFirst({ where: { source: "enquiries", problem: null, finishedAt: { not: null } }, orderBy: { id: "desc" }, select: { startedAt: true } });
      const verdicts = await m.readEnquiryMails(
        { dockets: new Set(known.map((k) => k.docketNo)), subjects: new Set(known.map((k) => m.subjectKey(k.emailSubject ?? "")).filter(Boolean)), tenderRefs: new Set(known.map((k) => k.tenderRefNo).filter((r): r is string => !!r)) },
        { after: last ? new Date(last.startedAt.getTime() - 86_400_000) : null, limit: 200 },
      );
      mails = verdicts.flatMap((v) => (v.row ? [v.row] : []));
      mailNote = `${verdicts.length} mails read, ${verdicts.filter((v) => v.kind === "skip").length} skipped`;
    }
    if (!full && !process.env.FLOW_ENQUIRY_MAILBOX?.trim()) throw new Error(`No enquiry source: ${fullProblem}; ${mailNote}`);
    return { rows: [...(full ?? []), ...mails], partial: !full, note: full ? mailNote : `enquiry list not read (${fullProblem}); ${mailNote}` };
  },

  mailTrail: async () => {
    const t = await adapter<MailTrail>("mail-trail.ts");
    const [mapping, sfg] = await Promise.all([t.readMailMapping(), t.readSfgDocs()]);
    const kind: Record<string, MailKeyType> = { contract: "contract", quotation: "quotation", mc: "mc", offer: "offer", di: "di", productionOrder: "prod_order", docket: "docket", partyOrder: "party_order", party: "party" };
    const rows: MailTrailRow[] = [...mapping, ...sfg].flatMap((r) =>
      kind[r.keyType] ? [{ orderKey: r.orderKey, keyType: kind[r.keyType], mailDate: r.mailDate, subject: r.subject, sender: r.from, docType: r.docType, fileName: r.fileName, status: r.status, link: r.link, driveLink: r.driveLink, source: r.source }] : [],
    );
    return { rows };
  },

  contractPlans: async () => {
    const c = await adapter<ContractCost>("contract-cost.ts");
    const rows: ContractPlanRow[] = (await c.readContractCosts()).map((x) => ({
      contractNo: x.contractNo,
      itemCode: x.itemCode,
      todayRateCost: x.todayRateCost,
      workingRateCost: x.workingRateCost,
      todayVaPct: pct(x.todayVaPct),
      workingVaPct: pct(x.workingVaPct),
      saleRateIncPv: x.saleRateIncPv,
      pvRate: x.pvRate,
      source: x.source,
    }));
    return { rows };
  },

  staff: async () => {
    const e = await adapter<Employees>("employees.ts");
    const rows: StaffRow[] = (await e.readEmployees()).map((x) => ({ staffCode: x.empCode, name: x.name, department: x.department, designation: x.designation }));
    return { rows };
  },

  // RM rate by date (SFG Data API date_wise_rm_rate), for "RM cost at bill-date rates" in the Order P&L.
  rmRates: async () => {
    const { readTable } = await import("../lib/dhulagori/source.ts");
    const rows: RmRateRow[] = (await readTable("date_wise_rm_rate")).flatMap((r) => {
      const itemCode = r.item_code?.trim();
      const fromDate = day(r.from_date);
      const rate = Number(r.rate);
      return itemCode && fromDate ? [{ itemCode, fromDate, toDate: day(r.to_date), rate: r.rate !== null && Number.isFinite(rate) ? rate : null, itemName: r.item_name?.trim() || null }] : [];
    });
    return { rows };
  },

  quotedCosts: async () => {
    const c = await adapter<ContractCost>("contract-cost.ts");
    const rows: QuotedCostRow[] = (await c.readQuotedCosts()).map((q) => ({ itemId: q.itemId, docket: q.docket, party: q.party, quotationNo: q.quotationNo, itemCode: q.itemCode, itemName: q.itemName, qtyKm: q.qtyKm, category: q.category, claude: q.claude, touhid: q.touhid }));
    return { rows };
  },
};

const wanted = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(READERS)) as StoreSource[];
const unknown = wanted.filter((s) => !(s in READERS));
if (unknown.length) {
  console.error(`Unknown source(s): ${unknown.join(", ")}. Known: ${Object.keys(READERS).join(", ")}`);
  process.exit(2);
}

const results: (StoreResult & { note?: string; ms: number })[] = [];
for (const source of wanted) {
  const t0 = Date.now();
  let res: StoreResult;
  let note: string | undefined;
  try {
    const read = await READERS[source]();
    note = read.note;
    res = await storeSource(db, source, read.rows as never, { partial: read.partial });
  } catch (e) {
    res = await storeSource(db, source, { problem: e instanceof Error ? e.message : String(e) });
  }
  const ms = Date.now() - t0;
  results.push({ ...res, note, ms });
  const label = STORE_SOURCES[source] ?? source;
  console.log(
    res.ok
      ? `OK   ${source.padEnd(16)} ${String(res.rows).padStart(6)} rows  +${res.added} added  ~${res.changed} changed  -${res.gone} gone${res.skipped ? `  ${res.skipped} skipped (no key)` : ""}  ${(ms / 1000).toFixed(1)}s  ${label}${note ? ` – ${note}` : ""}`
      : `FAIL ${source.padEnd(16)} kept last copy: ${res.problem}  (${label})`,
  );
}
await db.$disconnect();
process.exit(results.every((r) => r.ok) ? 0 : 1);
