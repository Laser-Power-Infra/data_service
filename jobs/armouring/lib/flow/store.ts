// Business Flow – stores what the office-LAN sync read (scripts/flow-sync.ts) into the app's own flow_* tables.
// Per source, in one transaction: rows are upserted by key; every changed field of an existing row is written to
// flow_change_log (who = "sync"); a row the source no longer gives is kept with gone_at set (baseline rule 6: old data
// is never overwritten silently). A failed or empty read stores a flow_sync_runs row with `problem` and changes nothing,
// so the last good rows stay. Node-runnable (relative .ts imports): the LAN script imports it directly.
import { Prisma, type PrismaClient } from "../generated/prisma/client.ts";
import type { PlanCost } from "./profit.ts";
import { usageRow } from "../access/usage.ts";
import { FLOW_SOURCES, type ContractLine, type EnquiryRow, type FlowSource, type QuotationLine, type SyncStatus, type TenderRow } from "./types.ts";

/** One mail mapped to an order document (Mail Documents – Mapping Guideline). */
export type MailKeyType = "contract" | "mc" | "prod_order" | "quotation" | "docket" | "tender" | "offer" | "di" | "party_order" | "party";
export const MAIL_KEY_TYPES: MailKeyType[] = ["contract", "mc", "prod_order", "quotation", "docket", "tender", "offer", "di", "party_order", "party"];
export type MailTrailRow = {
  orderKey: string;
  keyType: MailKeyType;
  mailDate: string | null;
  subject: string | null;
  sender: string | null; // kept only for @laserpowerinfra.com, else "external" (the store enforces it)
  docType: string | null;
  fileName?: string | null;
  status?: string | null;
  link: string | null;
  driveLink?: string | null;
  source: string | null;
};
/** RM rate in force per material from a date (SFG date_wise_rm_rate). */
export type RmRateRow = { itemCode: string; fromDate: string; toDate: string | null; rate: number | null; itemName: string | null };
/** Quotation-stage costing of one enquiry item (CLAUDE COSTINGS, ITEM COSTING). */
export type QuotedCostRow = { itemId: string; docket: string | null; party: string | null; quotationNo: string | null; itemCode: string | null; itemName: string | null; qtyKm: number | null; category: string | null; claude: Record<string, unknown> | null; touhid: Record<string, unknown> | null };
/** Planned cost per contract item as stored (Power BI CONT EX 2), VA in %. */
export type ContractPlanRow = PlanCost & { slno?: number | null; saleRateIncPv: number | null; pvRate: number | null; source: string | null };
/** ERP staff master (EMP_MASTER, oracle_f0e2d745): quotation OUR_STAFF_MASTER_CODE → name. */
export type StaffRow = { staffCode: string; name: string | null; department: string | null; designation: string | null };

/** Sources this store takes: the shared FLOW_SOURCES plus the ones not yet in lib/flow/types.ts. */
export const EXTRA_SOURCES = {
  contractPlans: "Planned RM cost per contract item (Power BI CONT EX 2)",
  staff: "ERP staff master (EMP_MASTER)",
  rmRates: "RM rates by date (SFG date_wise_rm_rate)",
  quotedCosts: "Quotation costing (CLAUDE COSTINGS, ITEM COSTING)",
} as const;
export type StoreSource = FlowSource | keyof typeof EXTRA_SOURCES;
export const STORE_SOURCES = { ...EXTRA_SOURCES, ...FLOW_SOURCES } as Record<StoreSource, string>;

export type SourceRows = {
  erpTenders: TenderRow[];
  tenderDashboard: TenderRow[];
  enquiries: EnquiryRow[];
  erpQuotations: QuotationLine[];
  erpContracts: ContractLine[];
  mailTrail: MailTrailRow[];
  contractPlans: ContractPlanRow[];
  staff: StaffRow[];
  rmRates: RmRateRow[];
  quotedCosts: QuotedCostRow[];
};
type RowsOf<S extends StoreSource> = S extends keyof SourceRows ? SourceRows[S] : unknown[];

export type StoreResult = { source: StoreSource; runId: number; ok: boolean; rows: number; added: number; changed: number; gone: number; skipped: number; problem: string | null };

type Rec = Record<string, unknown>;
type Tx = Prisma.TransactionClient;
type Delegate = {
  findMany(args?: object): Promise<Rec[]>;
  createMany(args: { data: Rec[] }): Promise<unknown>;
  deleteMany(args: { where: object }): Promise<unknown>;
  updateMany(args: { where: object; data: Rec }): Promise<unknown>;
};
type Model = "flowTender" | "flowEnquiry" | "flowQuotationLine" | "flowContractLine" | "flowMailTrail" | "flowContractPlan" | "flowStaff" | "flowRmRate" | "flowQuotedCost";
const delegate = (db: Tx | PrismaClient, m: Model) => (db as unknown as Record<Model, Delegate>)[m];

type Spec = {
  model: Model;
  table: string;
  keys: string[];
  fields: string[]; // fields this source owns: compared and written
  json?: string[];
  marks?: Rec; // flags set on every row this source writes
  owns?: (r: Rec) => boolean; // rows this source may mark gone; none = never marks gone
};

const TENDER_ERP = ["tenderRefNo", "vrDate", "utility", "customer", "description", "tenderType", "dueDate", "bidSubmitted", "minQtnLakh", "maxQtnLakh"];
const TENDER_DASH = ["aiRelevance", "approvals", "assignedTo", "participation", "participationReason", "result", "emd", "won", "docketNo", "contractNo", "loiPoNo", "ourValue", "diffPct", "location", "value", "deadline", "nextAction", "extra"];
const TENDER_JSON = ["approvals", "result", "emd", "extra"];

const SPECS: Record<StoreSource, Spec> = {
  erpTenders: { model: "flowTender", table: "flow_tenders", keys: ["tenderVrno"], fields: TENDER_ERP, json: TENDER_JSON, marks: { inErp: true }, owns: (r) => r.inErp === true },
  tenderDashboard: { model: "flowTender", table: "flow_tenders", keys: ["tenderVrno"], fields: TENDER_DASH, json: TENDER_JSON, marks: { inDashboard: true } },
  enquiries: {
    model: "flowEnquiry",
    table: "flow_enquiries",
    keys: ["docketNo"],
    fields: ["enquiryDate", "party", "utility", "quotationNo", "contractNo", "lostOrScope", "quotationDate", "accountHolder", "allocatedTo", "status", "emailId", "emailSubject", "contactNo", "reverseAuction", "cvaValue", "type", "item", "tenderQty", "priceBasis", "alRate", "cuRate", "tenderRefNo", "cvaText", "attachment", "alAlloyRate", "semiconRate", "xlpeRate", "st2Rate", "steelRate", "fillerRate", "source", "needsHuman", "needsHumanWhy"],
    // Rows made from enquiry mails come in a few at a time: only the full enquiry list marks its own rows gone.
    owns: (r) => r.source !== "mail",
  },
  erpQuotations: {
    model: "flowQuotationLine",
    table: "flow_quotation_lines",
    keys: ["quotationNo", "slno"],
    fields: ["quotationDate", "tenderVrno", "enquiryNo", "enquirySlno", "accCode", "client", "projectName", "itemCode", "itemName", "um", "qty", "value", "rate", "staffCode", "closed", "contractNo", "contractQty"],
    owns: () => true,
  },
  erpContracts: {
    model: "flowContractLine",
    table: "flow_contract_lines",
    keys: ["contractNo", "slno"],
    fields: ["contractDate", "customerCode", "itemCode", "itemName", "partyOrderNo", "partyOrderDate", "quotationNo", "quotationSlno", "tenderVrno", "um", "rate", "contractQty", "cancelledQty", "invoiceQty", "mfgClearanceQty", "balance", "value"],
    owns: () => true,
  },
  mailTrail: { model: "flowMailTrail", table: "flow_mail_trail", keys: ["mailKey"], fields: ["orderKey", "keyType", "mailDate", "subject", "sender", "docType", "fileName", "status", "link", "driveLink", "source"], owns: () => true },
  contractPlans: { model: "flowContractPlan", table: "flow_contract_plans", keys: ["contractNo", "itemCode"], fields: ["slno", "todayRateCost", "workingRateCost", "todayVaPct", "workingVaPct", "saleRateIncPv", "pvRate", "source"], owns: () => true },
  staff: { model: "flowStaff", table: "flow_staff", keys: ["staffCode"], fields: ["name", "department", "designation"], owns: () => true },
  rmRates: { model: "flowRmRate", table: "flow_rm_rates", keys: ["itemCode", "fromDate"], fields: ["toDate", "rate", "itemName"], owns: () => true },
  quotedCosts: { model: "flowQuotedCost", table: "flow_quoted_costs", keys: ["itemId"], fields: ["docket", "party", "quotationNo", "itemCode", "itemName", "qtyKm", "category", "claude", "touhid"], json: ["claude", "touhid"], owns: () => true },
};

/** Upper-case, no spaces: how document numbers are matched (lib/flow/chain.ts norm). */
const docNo = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, "").toUpperCase();
const LPI = /@laserpowerinfra\.com\s*>?\s*$/i;
/** Only our own senders are kept; any other address is stored as "external". */
export const senderOf = (s: string | null | undefined) => (!s?.trim() ? null : LPI.test(s.trim()) ? s.trim() : "external");
export const mailKeyOf = (m: Pick<MailTrailRow, "keyType" | "orderKey" | "link" | "mailDate" | "subject">) => `${m.keyType}|${docNo(m.orderKey)}|${m.link?.trim() || `${m.mailDate ?? ""}|${m.subject ?? ""}`}`;

/** Canonical text of a value, for comparing and for the change log (objects with sorted keys). */
export function canon(v: unknown): string | null {
  if (v === null || v === undefined || (typeof v === "object" && v === Prisma.DbNull)) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v instanceof Date) return v.toISOString();
  const sort = (x: unknown): unknown => (Array.isArray(x) ? x.map(sort) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort((x as Rec)[k])])) : x);
  return JSON.stringify(sort(v));
}

export type Diff = { field: string; old: string | null; new: string | null };
/** Fields of `next` that differ from `old` (owned fields only). */
export function diffRow(old: Rec, next: Rec, fields: string[]): Diff[] {
  const out: Diff[] = [];
  for (const f of fields) {
    if (!(f in next)) continue; // a source that does not give a field leaves it as it is
    const a = canon(old[f]);
    const b = canon(next[f]);
    if (a !== b) out.push({ field: f, old: a, new: b });
  }
  return out;
}

const keyOf = (spec: Spec, r: Rec) => spec.keys.map((k) => String(r[k])).join("/");

/** Rows as the table takes them: keys checked, mail rows normalised; rows without a key are skipped. */
function prepare(source: StoreSource, rows: unknown[], existing: Rec[]): { rows: Rec[]; skipped: number } {
  const spec = SPECS[source];
  const out = new Map<string, Rec>();
  let skipped = 0;
  const byRef = new Map<string, Rec>();
  if (source === "tenderDashboard") for (const r of existing) if (r.tenderRefNo && r.inErp) byRef.set(docNo(r.tenderRefNo as string), r);
  const vrnos = new Set(existing.map((r) => r.tenderVrno as string));
  for (const raw of rows as Rec[]) {
    let r: Rec = { ...raw };
    if (source === "mailTrail") {
      const m = raw as MailTrailRow;
      if (!m.orderKey?.trim() || !MAIL_KEY_TYPES.includes(m.keyType)) {
        skipped++;
        continue;
      }
      r = { ...m, orderKey: docNo(m.orderKey), sender: senderOf(m.sender), mailKey: mailKeyOf(m) };
    }
    if (source === "tenderDashboard") {
      // Matched to the ERP tender by VRNO, else by tender ref. no.; a tender not in the ERP yet is kept under REF:<ref no.>.
      const t = raw as TenderRow;
      const vrno = t.tenderVrno?.trim();
      const ref = docNo(t.tenderRefNo);
      const key = vrno && vrnos.has(vrno) ? vrno : ref && byRef.has(ref) ? (byRef.get(ref)!.tenderVrno as string) : vrno || (ref ? `REF:${t.tenderRefNo!.trim()}` : null);
      if (!key) {
        skipped++;
        continue;
      }
      r = { ...Object.fromEntries(TENDER_DASH.filter((f) => f in t).map((f) => [f, (t as Rec)[f] ?? null])), tenderVrno: key };
      // A tender only the dashboard knows also takes the dashboard's ERP-like fields.
      if (!vrnos.has(key)) for (const f of TENDER_ERP) if (f in t) r[f] = (t as Rec)[f] ?? null;
    }
    // Only the key and the fields this source owns are written (an ERP tender row never blanks the dashboard's fields).
    const take = [...spec.keys, ...spec.fields, ...(source === "tenderDashboard" ? TENDER_ERP : [])];
    r = Object.fromEntries(take.filter((f) => f in r).map((f) => [f, r[f] ?? null]));
    if (spec.keys.some((k) => r[k] === null || r[k] === undefined || r[k] === "")) {
      skipped++;
      continue;
    }
    out.set(keyOf(spec, r), r); // a key given twice: the last row wins
  }
  return { rows: [...out.values()], skipped };
}

const CHUNK = 500;
const chunks = <T>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));

/** Row data for createMany: only columns of the table, JSON nulls as DbNull. */
function toData(spec: Spec, r: Rec, columns: string[]): Rec {
  const out: Rec = {};
  for (const c of columns) if (c in r) out[c] = spec.json?.includes(c) && (r[c] === null || r[c] === undefined) ? Prisma.DbNull : r[c];
  return out;
}
const whereKeys = (spec: Spec, rows: Rec[]) => (spec.keys.length === 1 ? { [spec.keys[0]]: { in: rows.map((r) => r[spec.keys[0]]) } } : { OR: rows.map((r) => Object.fromEntries(spec.keys.map((k) => [k, r[k]]))) });

const BOOK = ["firstSeenAt", "syncedAt", "changedAt", "goneAt"];
const COLUMNS: Record<Model, string[]> = {
  flowTender: ["tenderVrno", ...TENDER_ERP, ...TENDER_DASH, "inErp", "inDashboard", ...BOOK],
  flowEnquiry: ["docketNo", ...SPECS.enquiries.fields, ...BOOK],
  flowQuotationLine: ["quotationNo", "slno", ...SPECS.erpQuotations.fields, ...BOOK],
  flowContractLine: ["contractNo", "slno", ...SPECS.erpContracts.fields, ...BOOK],
  flowMailTrail: ["mailKey", ...SPECS.mailTrail.fields, "pulledAt", ...BOOK],
  flowContractPlan: ["contractNo", "itemCode", ...SPECS.contractPlans.fields, ...BOOK],
  flowStaff: ["staffCode", ...SPECS.staff.fields, ...BOOK],
  flowRmRate: ["itemCode", "fromDate", ...SPECS.rmRates.fields, ...BOOK],
  flowQuotedCost: ["itemId", ...SPECS.quotedCosts.fields, ...BOOK],
};

/**
 * Store one source's read. `read` is the adapter's rows, or `{ problem }` when the read failed: then only a run row
 * with the problem is written and the last good rows stay. An empty read counts as a problem too.
 * `partial`: the read holds only some rows (e.g. new enquiry mails since the last run): rows it does not give are not
 * marked gone, and an empty read is a run with nothing new rather than a problem.
 */
export async function storeSource<S extends StoreSource>(db: PrismaClient, source: S, read: RowsOf<S> | { problem: string }, opts: { partial?: boolean } = {}): Promise<StoreResult> {
  const spec = SPECS[source];
  const run = await db.flowSyncRun.create({ data: { source } });
  const fail = async (problem: string, rows = 0) => {
    await db.flowSyncRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), rows, problem } });
    return { source, runId: run.id, ok: false, rows, added: 0, changed: 0, gone: 0, skipped: 0, problem };
  };
  if (!Array.isArray(read)) return fail(read.problem || "Read failed");
  if (!read.length) {
    if (!opts.partial) return fail("The source returned no rows; kept the last copy");
    await db.flowSyncRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), rows: 0, added: 0, changed: 0, gone: 0 } });
    return { source, runId: run.id, ok: true, rows: 0, added: 0, changed: 0, gone: 0, skipped: 0, problem: null };
  }
  try {
    const now = new Date();
    const why = `${source} sync, run #${run.id}`;
    const counts = await db.$transaction(
      async (tx) => {
        const d = delegate(tx, spec.model);
        const existing = await d.findMany();
        const { rows, skipped } = prepare(source, read, existing);
        if (!rows.length) throw new Error(`None of the ${read.length} rows had a usable key; kept the last copy`);
        const byKey = new Map(existing.map((r) => [keyOf(spec, r), r]));
        const hadRows = existing.some((r) => (spec.owns ? spec.owns(r) : true));
        const logs: Rec[] = [];
        const log = (key: string, field: string, oldV: string | null, newV: string | null) => logs.push({ who: "sync", at: now, tableName: spec.table, rowKey: key, field, oldValue: oldV, newValue: newV, why });
        const added: Rec[] = [];
        const changed: Rec[] = [];
        const seen = new Set<string>();
        for (const r of rows) {
          const k = keyOf(spec, r);
          seen.add(k);
          const old = byKey.get(k);
          const next = { ...r, ...spec.marks };
          if (!old) {
            added.push({ ...next, firstSeenAt: now, syncedAt: now, ...(source === "mailTrail" ? { pulledAt: now } : {}) });
            if (hadRows) log(k, "_row", null, "added");
            continue;
          }
          const diffs = diffRow(old, next, [...spec.fields, ...Object.keys(spec.marks ?? {})]);
          if (old.goneAt && spec.owns?.(old)) diffs.push({ field: "_row", old: "gone", new: "present" });
          if (!diffs.length) continue;
          for (const df of diffs) log(k, df.field, df.old, df.new);
          changed.push({ ...old, ...next, syncedAt: now, changedAt: now, goneAt: spec.owns?.(old) ? null : old.goneAt });
        }
        const gone = spec.owns && !opts.partial ? existing.filter((r) => spec.owns!(r) && !r.goneAt && !seen.has(keyOf(spec, r))) : [];
        for (const r of gone) log(keyOf(spec, r), "_row", "present", "gone");

        const cols = COLUMNS[spec.model];
        // A changed row is rewritten whole (its first-seen time kept); its old values are in the change log.
        for (const c of chunks(changed)) {
          await d.deleteMany({ where: whereKeys(spec, c) });
          await d.createMany({ data: c.map((r) => toData(spec, r, cols)) });
        }
        for (const c of chunks(added)) await d.createMany({ data: c.map((r) => toData(spec, r, cols)) });
        for (const c of chunks(gone)) await d.updateMany({ where: whereKeys(spec, c), data: { goneAt: now } });
        for (const c of chunks(logs)) await tx.flowChangeLog.createMany({ data: c as Prisma.FlowChangeLogCreateManyInput[] });
        return { rows: rows.length, added: added.length, changed: changed.length, gone: gone.length, skipped };
      },
      { timeout: 300_000, maxWait: 30_000 },
    );
    await db.flowSyncRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), rows: counts.rows, added: counts.added, changed: counts.changed, gone: counts.gone } });
    return { source, runId: run.id, ok: true, problem: null, ...counts };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e), read.length);
  }
}

export type FlowSyncStatus = Omit<SyncStatus, "source"> & { source: StoreSource; lastTriedAt: string | null };

/** Per source: when it last synced well, its rows then, and the problem of the latest run if that one failed. */
export async function syncStatus(db: PrismaClient, sources: StoreSource[]): Promise<FlowSyncStatus[]> {
  return Promise.all(
    sources.map(async (source) => {
      const [good, last] = await Promise.all([
        db.flowSyncRun.findFirst({ where: { source, problem: null, finishedAt: { not: null } }, orderBy: { id: "desc" }, select: { finishedAt: true, rows: true } }),
        db.flowSyncRun.findFirst({ where: { source, finishedAt: { not: null } }, orderBy: { id: "desc" }, select: { finishedAt: true, problem: true } }),
      ]);
      return { source, finishedAt: good?.finishedAt?.toISOString() ?? null, rows: good?.rows ?? 0, problem: last?.problem ?? null, lastTriedAt: last?.finishedAt?.toISOString() ?? null };
    }),
  );
}

/** SyncStatus for every FLOW_SOURCES key (the pages' "last synced" strip). */
export async function lastSynced(db: PrismaClient): Promise<SyncStatus[]> {
  const rows = await syncStatus(db, Object.keys(FLOW_SOURCES) as FlowSource[]);
  return rows.map(({ source, finishedAt, rows: n, problem }) => ({ source: source as FlowSource, finishedAt, rows: n, problem }));
}

export type StageLimitPatch = Partial<{ standardDays: number | null; owner: string | null; backupOwner: string | null; hod: string | null; escalateTo: string | null }>;

/**
 * Set a stage's standard time / owners (the MD's decision); every changed field is logged with who and why, in the flow
 * change log and the usage log (/admin/usage). `by`: the user's email, or CLAUDE_WHO (lib/access/usage.ts) from Claude or a script.
 */
export async function setStageLimit(db: PrismaClient, stageNo: number, patch: StageLimitPatch, by: string, why: string) {
  if (patch.standardDays != null && !(patch.standardDays > 0)) throw new Error("Standard days must be more than 0");
  let logged: Diff[] = [];
  const row = await db.$transaction(async (tx) => {
    const old = await tx.flowStageLimit.findUnique({ where: { stageNo } });
    if (!old) throw new Error(`No stage ${stageNo}`);
    const diffs = diffRow(old as unknown as Rec, patch as Rec, Object.keys(patch));
    if (!diffs.length) return old;
    const now = new Date();
    await tx.flowChangeLog.createMany({ data: diffs.map((d) => ({ who: by, at: now, tableName: "flow_stage_limits", rowKey: String(stageNo), field: d.field, oldValue: d.old, newValue: d.new, why })) });
    logged = diffs;
    return tx.flowStageLimit.update({ where: { stageNo }, data: { ...patch, setBy: by, setOn: now } });
  });
  // After the change is in: a usage-log line that cannot be written never undoes it.
  if (logged.length)
    await db.usageLog
      .createMany({ data: logged.map((d) => usageRow(by, { kind: "edit", screen: "/flow/response", what: `flow_stage_limits:${stageNo}`, field: d.field, old: d.old, new: d.new })) })
      .catch((e) => console.error("[usage] could not log stage limit", e));
  return row;
}
