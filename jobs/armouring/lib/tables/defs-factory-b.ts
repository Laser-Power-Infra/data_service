import type { PlantId } from "../plants.ts";
import { isPlant } from "../plants.ts";
import { bomFlags, type BomCheck } from "../factory/bom-check.ts";
import { MATCH_LABEL, type MatchKind } from "../factory/stages.ts";
import { statusText, type CuringRow } from "../curing/hotset.ts";
import { READY_TONE } from "../sales/status.ts";
import type { ColumnDef, RowsTableDef, TableDef, TableScope } from "./defs.ts";
import type { PageSize, Row } from "./shared.ts";

// Tables of the factory-b pages (09-Dec-26 conversion to the server-side table). Registered in TABLES (defs.ts) by one spread.
// All computed: each group's rows are built once per plant and scope key by FACTORY_B_BUILD below, read through
// cachedFactoryB (lib/cached.ts), so a detail page loads its order / item once for all its tables.

const NOT_LINKED = "Not linked"; // as lib/factory/entry-data.ts (not imported: it loads the database client)

/** "2026-12-07 14:05" in IST: reads plainly and sorts in time order as text. */
export const istText = (d: Date | null) => (d ? new Date(d.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 16).replace("T", " ") : null);
const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

const t = (key: string, label: string, more: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...more });
const n = (key: string, label: string, format: ColumnDef["format"] = "plain"): ColumnDef => ({ key, label, kind: "number", format });
const day = (key: string, label: string): ColumnDef => ({ key, label, kind: "day" });
const hidden = (key: string): ColumnDef => ({ key, label: key, kind: "text", hidden: true });

/** A computed table whose rows come from one build group (see FACTORY_B_BUILD). */
function def(name: string, group: string, title: string, columns: ColumnDef[], defaultSort: RowsTableDef["defaultSort"], defaultSize: PageSize = 25): RowsTableDef {
  return {
    name,
    title,
    columns,
    defaultSort,
    defaultSize,
    rows: async ({ machine, key = "" }: TableScope) => {
      const plant = machine.toLowerCase();
      if (!isPlant(plant)) return [];
      // Dynamic: lib/cached.ts pulls in next/cache, which the table tests must not load.
      const { cachedFactoryB } = await import("../cached.ts");
      return (await cachedFactoryB(plant, group, key))[name] ?? [];
    },
  };
}

// ---- pure row shaping (tested in tests/tables/factory-b.test.ts) ----

export function bomCheckRows(checks: BomCheck[], changes: { contractNo: string | null; itemCode: string | null; [k: string]: unknown }[]): Row[] {
  return checks.map((c) => {
    const flags = bomFlags(c, changes.filter((x) => x.contractNo === c.contractNo && x.itemCode === c.fgItemCode) as never);
    const flag = flags.some((f) => f.tone === "critical") ? "Critical" : flags.length ? "Check" : "OK";
    return {
      prodOrder: c.prodOrder, flag, chain: c.chain, contract: c.contractNo ?? "", item: c.fgItemCode ?? "", mcBom: c.mcBom ?? "", orderChain: c.orderChain ?? "",
      mcKg: c.mcKg || null, prodKg: c.prodKg || null, diffPct: c.diffPct,
      drum: [c.drumCode, c.packingM ? `${c.packingM} m` : null].filter(Boolean).join(" · "), flags: flags.map((f) => f.text).join(" | "),
    };
  });
}

export function curingRows(rows: CuringRow[]): Row[] {
  return rows.map((r) => ({
    drumNo: r.drumNo,
    line: r.line ?? "",
    orders: r.prodOrders.join(", "),
    cycle: r.cycleNo,
    curing: r.curingStartAt ? `${istText(r.curingStartAt)} → ${r.curingEndAt ? istText(r.curingEndAt) : "running"}` : null,
    hours: r.actualHrs !== null || r.plannedHrs !== null ? `${r.actualHrs ?? "–"} / ${r.plannedHrs ?? "–"}` : null,
    timeCheck: r.timeCheck === "UNDER_CURED" ? "Under-cured" : r.timeCheck === "NO_RECIPE" ? "No recipe" : r.timeCheck === "OK" ? "OK" : null,
    status: statusText(r),
    hotSet: r.hotSetPct !== null || r.permanentSetPct !== null ? `${r.hotSetPct ?? "–"} / ${r.permanentSetPct ?? "–"}` : null,
    testedAt: istText(r.testedAt),
  }));
}

type Loose = {
  lines: { id: number; itemText: string; receipt: { id: number; party: string; docNo: string } }[];
  bobbins: { id: number; bobbinNo: string; coil: { id: number; coilNo: string } }[];
  drums: { id: number; drumCode: string | null; receipt: { id: number; party: string; docNo: string } }[];
};
/** Factory home: entries that did not link by themselves; `path` is the page to link them on. */
export function notLinkedRows({ lines, bobbins, drums }: Loose): Row[] {
  return [
    ...lines.map((l) => ({ kind: "No ERP item", entry: l.itemText, path: `/factory/material/${l.receipt.id}`, from: `${l.receipt.party}, ${l.receipt.docNo}` })),
    ...bobbins.map((b) => ({ kind: "Not in the Bobbin Log", entry: `Bobbin ${b.bobbinNo}`, path: `/factory/steel/${b.coil.id}`, from: `coil ${b.coil.coilNo}` })),
    ...drums.map((d) => ({ kind: "Unknown drum code", entry: `Drum ${d.drumCode}`, path: `/factory/material/${d.receipt.id}`, from: `${d.receipt.party}, ${d.receipt.docNo}` })),
  ];
}

type Offer = { offerNo: string; offerDate: Date | null; proposeDate: Date | null; qtyOffered: number; qtyInspected: number; qtyBalance: number };
type Req = { mcNo: string | null; requestedAt: Date | null; proposeDate: Date | null; qty: number };
export function callRows(offers: Offer[], requests: Req[]): Row[] {
  return [
    ...offers.map((o) => ({ kind: "Offer", no: o.offerNo, date: ymd(o.offerDate), call: ymd(o.proposeDate), qty: o.qtyOffered, done: o.qtyInspected, left: o.qtyBalance })),
    ...requests.map((r) => ({ kind: "Request", no: r.mcNo, date: ymd(r.requestedAt), call: ymd(r.proposeDate), qty: r.qty, done: null, left: null })),
  ];
}

const WEAK = "Weaker match: check";
const mailCopyRow = (m: { subject: string; url: string; received: string; sender: string; poNo: string | null; weak: boolean }) => ({
  subject: m.subject, url: m.url, received: m.received, sender: m.sender, poNo: m.poNo, weak: m.weak ? WEAK : null,
});

// ---- the build groups: every table's rows of one plant and scope key ----

type Build = (plant: PlantId, key: string) => Promise<Record<string, Row[]>>;
const NONE: Record<string, Row[]> = {};
const db = async (plant: PlantId) => (await import("../db.ts")).dbFor(plant);

export const FACTORY_B_BUILD: Record<string, Build> = {
  orders: async (plant) => {
    const { loadOrders } = await import("../factory/data.ts");
    return { "factory-orders": (await loadOrders(await db(plant))).rows };
  },
  bom: async (plant) => {
    const d = await db(plant);
    const { loadBomChecks } = await import("../factory/bom-data.ts");
    const [checks, changes] = await Promise.all([loadBomChecks(d), d.mcBomChange.findMany({ orderBy: { at: "desc" } })]);
    return { "factory-bom-checks": bomCheckRows(checks, changes) };
  },
  cost: async (plant) => {
    const { orderCosts } = await import("../factory/cost-data.ts");
    const costs = await orderCosts(await db(plant));
    return {
      "factory-cost": costs.map((c) => ({ prodOrder: c.prodOrder, contractNo: c.contractNo ?? "", fgItemCode: c.fgItemCode ?? "", stages: `${c.fixedStages} of ${c.stages.length}`, soFar: c.soFar, full: c.full, saleValue: c.saleValue, rmShare: c.rmShare, unpriced: c.unpriced.join(", ") })),
    };
  },
  di: async (plant) => {
    const { loadDiGap } = await import("../mail/mc-data.ts");
    const { requests } = await loadDiGap(await db(plant));
    return {
      "factory-di-requests": requests.map((r) => ({ refs: [...r.contractNos, ...r.mcNos, ...r.offerNos, ...r.inspectionNos].join(", "), status: r.status, requested: ymd(r.requestedAt), finance: ymd(r.financeAt), marketing: ymd(r.marketingAt), days: r.daysWaiting, subject: r.subject })),
    };
  },
  mc: async (plant) => {
    const { loadMcGap } = await import("../mail/mc-data.ts");
    const { requests } = await loadMcGap(await db(plant));
    return {
      "factory-mc-requests": requests.map((r) => ({ contracts: r.contractNos.join(", "), status: r.status, requested: ymd(r.requestedAt), approved: ymd(r.approvedAt), mcs: r.mcNos.join(", "), prodOrders: r.prodOrders.join(", "), days: r.daysWaiting, subject: r.subject })),
    };
  },
  items: async (plant) => {
    if (plant !== "kgp") return NONE; // the sales chain is read for Kharagpur only
    const { loadItems } = await import("../sales/data.ts");
    const round = (v: number) => Math.round(v * 1000) / 1000;
    const { items } = await loadItems(await db(plant));
    return {
      "factory-items": items.map((i) => ({ id: i.id, contract: i.contract, owner: i.owner, party: i.party, poNo: i.poNo, item: i.item, ordered: round(i.ordered), toSupply: round(i.toSupply), status: i.status, stage: i.stage, kmLeft: i.kmLeft, nextCall: i.nextCall, callFrom: i.callFrom, ready: i.ready, pv: i.pv, scheduleEnd: i.scheduleEnd })),
    };
  },
  "material-external": async (plant) => ({ "factory-material-external": await receipts(plant, false) }),
  "material-inhouse": async (plant) => ({ "factory-material-inhouse": await receipts(plant, true) }),
  samples: async (plant) => {
    const { loadStageLots } = await import("../factory/sampling-data.ts");
    return { "factory-samples": await loadStageLots(await db(plant)) };
  },
  "is-rules": async (plant, key) => {
    const [standard, edition] = key.split("|");
    const d = await db(plant);
    const { stageLabel } = await import("../factory/sampling.ts");
    const [scale, checks] = await Promise.all([
      d.isSampling.findMany({ where: { standard, edition }, orderBy: { lotFrom: "asc" } }),
      d.isCheck.findMany({ where: { standard, edition }, orderBy: { seq: "asc" } }),
    ]);
    return {
      "factory-is-scale": scale.map((s) => ({ drums: s.lotTo === null ? `${s.lotFrom} and above` : `${s.lotFrom}–${s.lotTo}`, sample: s.sample, accept: s.accept })),
      "factory-is-checks": checks.map((c) => ({
        id: c.id,
        stage: stageLabel(c.stage),
        name: `${c.name}${c.onlyFor ? ` (${c.onlyFor})` : ""}`,
        rule: c.kind === "ok" ? "Pass / Fail" : `${c.kind === "min" ? "at least" : "at most"} ${c.limit ?? "per lot"}${c.unit ? ` ${c.unit}` : ""}`,
        inUse: c.active ? "In use" : "Not in use",
        note: c.note,
        kind: c.kind,
        limit: c.limit,
        active: c.active,
      })),
    };
  },
  steel: async (plant) => {
    const { loadCoilRows } = await import("../factory/entry-data.ts");
    return { "factory-steel-coils": (await loadCoilRows(await db(plant))).map(({ photos, ...r }) => (void photos, r)) };
  },
  drawings: async (plant) => {
    const d = await db(plant);
    const { drawingOrderCounts, loadDrawings } = await import("../factory/data.ts");
    const drawings = await loadDrawings(d);
    const counts = await drawingOrderCounts(d, drawings);
    return {
      "factory-drawings": drawings.map((x) => ({ id: x.id, title: x.title, url: x.url, matchOn: MATCH_LABEL[x.matchKind as MatchKind] ?? x.matchKind, matchValue: x.matchValue, orders: counts.get(x.id) ?? 0, addedBy: x.addedBy, addedAt: istText(x.addedAt) })),
    };
  },
  mails: async (plant) => {
    if (plant !== "kgp") return NONE;
    const { loadMails } = await import("../mail/data.ts");
    const rows = await loadMails(await db(plant));
    return { "factory-mails": rows.map(({ links, ...r }) => ({ ...r, links: JSON.stringify(links) })) };
  },
  curing: async (_plant, key) => {
    const { curingForOrders } = await import("../curing/source.ts");
    return { "factory-curing": curingRows((await curingForOrders(key.split(",").filter(Boolean))) ?? []) };
  },
  home: async (plant) => {
    const { notLinked } = await import("../factory/entry-data.ts");
    return { "factory-not-linked": notLinkedRows(await notLinked(await db(plant))) };
  },
  order: async (plant, prodOrder) => {
    const d = await db(plant);
    const kgp = plant === "kgp";
    const [{ loadOrder }, { coilsForOrder }, { orderCosts }, { loadBomChecks }, { mailsForOrder }, { itemsForOrder }, { mcMailsForOrder }, { itemId }] = await Promise.all([
      import("../factory/data.ts"), import("../factory/entry-data.ts"), import("../factory/cost-data.ts"), import("../factory/bom-data.ts"),
      import("../mail/data.ts"), import("../sales/data.ts"), import("../mail/mc-data.ts"), import("../sales/status.ts"),
    ]);
    const data = await loadOrder(d, prodOrder);
    if (!data) return NONE;
    const [coils, cost, bom, mails, items, mcMails] = await Promise.all([
      coilsForOrder(d, prodOrder, data.order.lotNo),
      kgp ? orderCosts(d, [prodOrder]).then((c) => c[0] ?? null) : null,
      kgp ? loadBomChecks(d, prodOrder).then((c) => c[0] ?? null) : null,
      kgp ? mailsForOrder(d, prodOrder) : [],
      kgp ? itemsForOrder(d, prodOrder) : [],
      kgp ? mcMailsForOrder(d, prodOrder) : [],
    ]);
    return {
      "factory-order-lines": data.bar.flatMap((s) => s.lines.map((l) => ({ stage: s.label, sfgItem: l.sfgItem, sfgCode: l.sfgCode, netQty: l.netQty, doneQty: l.doneQty, balance: l.balance }))),
      "factory-order-materials": data.materials.map((m) => ({ ...m, kgPerKm: Math.round(m.kgPerKm * 100) / 100 })),
      "factory-order-coils": coils,
      "factory-order-cost": (cost?.stages ?? []).map((s) => ({ stage: `${s.stage} · ${s.sfgCode}`, status: s.status, started: s.startedOn ? `${s.startedOn.toISOString().slice(0, 10)} (${s.startedFrom === "done_change" ? "first done" : "commitment"})` : "", perUnit: s.perUnit, done: `${s.doneQty} / ${s.netQty}`, soFar: s.soFar, full: s.full, unpriced: s.unpriced.join(", ") })),
      "factory-order-bom-moved": (bom?.changed ?? []).map((m) => ({ material: `${m.materialCode} ${m.material}`, mc: m.mc, prod: m.prod, diff: m.diff })),
      "factory-order-items": items.map((l) => ({
        id: itemId(l.contractNo, l.slno), item: `${l.contractNo} / ${l.slno}`,
        chain: [l.enquiryNo && `Enquiry ${l.enquiryNo}`, l.quotationNo && `Quotation ${l.quotationNo}`, l.poNo && `PO ${l.poNo}`, `MC ${l.mcNos.join(", ")}`].filter(Boolean).join(" → "),
        party: l.party, owner: l.owner,
      })),
      "factory-order-mails": mails.map((m) => ({ ...mailCopyRow(m), files: m.files.join(", "), how: m.how })),
      "factory-order-mc-mails": mcMails.map((m) => ({ kind: m.kind === "mc_reply" ? "MC no. given" : m.kind === "approval" ? "Approved" : "Request", at: istText(m.at), subject: m.subject, url: m.url, refs: [...m.contractNos, ...m.mcNos].join(" · ") })),
      "factory-order-drawings": data.drawings.map((x) => ({ title: x.title, url: x.url, via: x.via })),
    };
  },
  item: async (plant, key) => {
    if (plant !== "kgp") return NONE;
    const [{ loadItem }, { parseItemId }, { mcRequestsForContract }] = await Promise.all([import("../sales/data.ts"), import("../sales/status.ts"), import("../mail/mc-data.ts")]);
    const id = parseItemId(key);
    const d = await db(plant);
    const data = id ? await loadItem(d, id.contractNo, id.slno) : null;
    if (!data) return NONE;
    const { line, chain, mcDetail, mails } = data;
    const [reqs, bills] = await Promise.all([
      mcRequestsForContract(d, line.contractNo),
      d.saleBillLine.findMany({ where: { contractNo: line.contractNo, itemCode: line.itemCode }, orderBy: { billDate: "desc" } }),
    ]);
    return {
      "factory-item-calls": callRows(chain.offers, chain.requests),
      "factory-item-mcs": mcDetail.map((m) => ({ mc: `${m.mcNo} / ${m.slno}`, qty: m.qty, stock: m.stock, offered: m.qtyOffered, inspected: m.qtyInspected, di: m.qtyDi, billed: m.qtyBilled })),
      "factory-item-mails": mails.map(mailCopyRow),
      "factory-item-mc-requests": reqs.map((r) => ({ status: r.status, requested: ymd(r.requestedAt), approved: ymd(r.approvedAt), mcs: r.mcNos.join(", "), prodOrders: r.prodOrders.join(", "), days: r.daysWaiting, subject: r.subject })),
      "factory-item-bills": bills.map((b) => ({ billNo: b.billNo, date: ymd(b.billDate), qty: b.qty, foNo: b.foNo ?? "", transporter: b.transporter, lrNo: b.lrNo, truckNo: b.truckNo, toPlace: b.toPlace })),
    };
  },
};

async function receipts(plant: PlantId, inhouse: boolean): Promise<Row[]> {
  const { loadReceiptLines } = await import("../factory/entry-data.ts");
  return (await loadReceiptLines(await db(plant), inhouse)).map(({ photos, ...r }) => (void photos, r));
}

// ---- the definitions ----

const STAGE_TONES = { "All stages done": "good", "No SFG lines": "neutral" } as const;
const ITEM_STATUS_TONES = {
  Supplied: "good", "Inspected, DI pending": "warning", "Offered for inspection": "good", "Call requested": "neutral", "In production": "neutral",
  "In stock": "good", "Produced, not offered": "warning", "Production order, no stage": "neutral", "No production order": "critical",
} as const;
const MC_REQ_TONES = { Requested: "critical", Approved: "warning", "MC issued": "warning", "Production order raised": "good" } as const;
const WEAK_COL = t("weak", "Match", { tones: { [WEAK]: "warning" } });

const receiptColumns = (inhouse: boolean): ColumnDef[] => [
  t("receipt", "Receipt", { href: "/factory/material" }),
  t("saved", "Saved (IST)"),
  ...(inhouse ? [] : [t("source", "Came from")]),
  t("party", inhouse ? "From unit" : "Sent by"),
  t("docNo", "Document no."),
  day("docDate", "Doc date"),
  t("item", "Material as written"),
  t("erpItem", "ERP item", { tones: { [NOT_LINKED]: "warning" } }),
  n("qty", "Qty"),
  t("unit", "Unit"),
  n("weightKg", "Net kg"),
  t("lotNo", "Coil / lot / batch"),
  ...(inhouse ? [t("drum", "Drum code")] : []),
  t("savedBy", "Saved by"),
  hidden("key"),
];

const mailCopyColumns = [t("subject", "Subject"), hidden("url"), t("received", "Received (IST)"), t("sender", "From"), t("poNo", "PO no."), WEAK_COL];

export const FACTORY_B_TABLES = {
  "factory-orders": def("factory-orders", "orders", "Production orders", [
    t("prodOrder", "Order", { href: "/factory/orders" }),
    t("party", "Customer"),
    t("cable", "Cable"),
    n("size", "Size (sq mm)"),
    n("cores", "Cores"),
    t("insulation", "Insulation"),
    t("lot", "Lot"),
    t("stage", "Current stage", { tones: STAGE_TONES }),
    n("kmLeft", "km left", "km"),
    t("drawing", "Drawing", { tones: { Linked: "good", "No drawing": "warning" } }),
    t("orderCopy", "Order copy mail", { tones: { Found: "good", "Not found": "warning" } }),
  ], { key: "kmLeft", dir: "desc" }),
  "factory-bom-checks": def("factory-bom-checks", "bom", "BOM checks", [
    t("prodOrder", "Production order", { href: "/factory/orders" }),
    t("flag", "Flag", { tones: { Critical: "critical", Check: "warning", OK: "good" } }),
    t("chain", "Chain BOM", { tones: { Matches: "good", "Different chain BOM": "critical", "No chain BOM mapped": "warning", "No MC BOM": "warning" } }),
    t("contract", "Contract"),
    t("item", "FG item"),
    t("mcBom", "MC BOM (non-chain)"),
    t("orderChain", "Order's chain BOM"),
    n("mcKg", "MC kg / unit"),
    n("prodKg", "Production kg / unit"),
    n("diffPct", "Weight change %"),
    t("drum", "Drum · packing"),
    t("flags", "What to look at"),
  ], { key: "flag", dir: "asc" }),
  "factory-cost": def("factory-cost", "cost", "Stage cost", [
    t("prodOrder", "Production order", { href: "/factory/orders" }),
    t("contractNo", "Contract"),
    t("fgItemCode", "FG item"),
    t("stages", "Stages fixed"),
    n("soFar", "RM cost so far (Rs)"),
    n("full", "RM cost in full (Rs)"),
    n("saleValue", "Contract value (Rs)"),
    n("rmShare", "RM % of contract value"),
    t("unpriced", "No FIFO price for"),
  ], { key: "rmShare", dir: "desc" }),
  "factory-di-requests": def("factory-di-requests", "di", "DI requests", [
    t("refs", "Contract / MC / offer / inspection"),
    t("status", "Status", { tones: { Requested: "critical", "Finance approved": "warning", "Marketing approved": "warning", Approved: "warning", "DI entered": "good" } }),
    day("requested", "Requested"),
    day("finance", "Finance approved"),
    day("marketing", "Marketing approved"),
    n("days", "Days waiting"),
    t("subject", "Mail subject"),
  ], { key: "days", dir: "desc" }),
  "factory-mc-requests": def("factory-mc-requests", "mc", "MC requests", [
    t("contracts", "Contract"),
    t("status", "Status", { tones: MC_REQ_TONES }),
    day("requested", "Requested"),
    day("approved", "Approved"),
    t("mcs", "MC no."),
    t("prodOrders", "Production orders"),
    n("days", "Days waiting"),
    t("subject", "Mail subject"),
  ], { key: "days", dir: "desc" }),
  "factory-items": def("factory-items", "items", "Ordered items", [
    hidden("id"),
    t("contract", "Contract item", { href: "/factory/items", hrefKey: "id" }),
    t("owner", "Marketing"),
    t("party", "Party"),
    t("poNo", "Party PO"),
    t("item", "Item"),
    n("ordered", "Ordered"),
    n("toSupply", "Left to bill"),
    t("status", "Status", { tones: ITEM_STATUS_TONES }),
    t("stage", "Stage at plant"),
    n("kmLeft", "km left at plant", "km"),
    day("nextCall", "Inspection call"),
    t("callFrom", "Call from"),
    t("ready", "Ready by call?", { tones: READY_TONE }),
    t("pv", "PV"),
    day("scheduleEnd", "Schedule end"),
  ], { key: "nextCall", dir: "asc" }),
  "factory-material-external": def("factory-material-external", "material-external", "Received (external)", receiptColumns(false), { key: "saved", dir: "desc" }),
  "factory-material-inhouse": def("factory-material-inhouse", "material-inhouse", "Received (in-house)", receiptColumns(true), { key: "saved", dir: "desc" }),
  "factory-samples": def("factory-samples", "samples", "Sampled lots", [
    t("id", "Sampling", { href: "/factory/samples" }),
    t("lotNo", "Lot"),
    t("stage", "Stage"),
    t("standard", "Standard"),
    n("drums", "Drums (N)"),
    n("sample", "To sample (n)"),
    n("accept", "Defectives allowed"),
    t("sampled", "Sampled"),
    n("defective", "Defective"),
    t("status", "Status", { tones: { Accepted: "good", Rejected: "critical", Sampling: "warning" } }),
    day("started", "Started"),
    t("startedBy", "By"),
  ], { key: "started", dir: "desc" }),
  // Scope key: "<standard>|<edition>". Rows keep the IS table's order.
  "factory-is-scale": def("factory-is-scale", "is-rules", "Scale of sampling", [t("drums", "Drums in lot"), n("sample", "Sample"), n("accept", "Defectives allowed")], null, 10),
  "factory-is-checks": def("factory-is-checks", "is-rules", "Checks on the cut sample", [
    hidden("id"),
    t("stage", "Stage"),
    t("name", "Check"),
    t("rule", "Limit"),
    t("inUse", "In use", { tones: { "In use": "good", "Not in use": "neutral" } }),
    t("note", "Note"),
    hidden("kind"),
    { key: "limit", label: "limit", kind: "number", hidden: true },
    { key: "active", label: "active", kind: "bool", hidden: true },
  ], null, 25),
  "factory-steel-coils": def("factory-steel-coils", "steel", "Coils and bobbins", [
    t("coil", "Entry", { href: "/factory/steel" }),
    t("saved", "Saved (IST)"),
    t("coilNo", "Coil no."),
    t("heatNo", "Heat / lot"),
    t("size", "Strip / wire"),
    n("coilKg", "Coil kg"),
    t("bobbinNo", "Bobbin"),
    n("bobbinKg", "Bobbin kg"),
    t("lot", "Armouring lot", { tones: { [NOT_LINKED]: "warning", "No bobbins yet": "neutral" } }),
    hidden("key"),
  ], { key: "saved", dir: "desc" }),
  "factory-drawings": def("factory-drawings", "drawings", "Drawings", [
    hidden("id"),
    t("title", "Drawing"),
    hidden("url"),
    t("matchOn", "Matches on"),
    t("matchValue", "Value"),
    n("orders", "Orders linked", "int"),
    t("addedBy", "Added by"),
    t("addedAt", "Added (IST)"),
  ], { key: "title", dir: "asc" }),
  "factory-mails": def("factory-mails", "mails", "Order mails", [
    hidden("id"),
    t("received", "Received (IST)"),
    t("sender", "From"),
    t("subject", "Subject"),
    t("party", "Customer"),
    t("poNo", "PO no."),
    t("contractNo", "Contract no."),
    t("status", "Status", { tones: { Read: "good", "Not an order copy": "neutral", Waiting: "warning", "Could not read": "critical" } }),
    t("orders", "Orders"),
    t("match", "Matched on", { tones: { Unmatched: "warning", "Contract / PO no.": "good", "Party + size (weaker)": "warning", "Linked by hand": "neutral" } }),
    hidden("url"),
    hidden("error"),
    hidden("links"),
  ], { key: "received", dir: "desc" }),
  // Scope key: the production orders, comma-separated.
  "factory-curing": def("factory-curing", "curing", "Curing drums", [
    t("drumNo", "Core drum"),
    t("line", "Line"),
    t("orders", "Orders"),
    n("cycle", "Cycle", "int"),
    t("curing", "Curing (IST)"),
    t("hours", "Hours (actual / planned)"),
    t("timeCheck", "Time check", { tones: { "Under-cured": "critical", OK: "good" } }),
    t("status", "Status", { tones: { "Hot set passed": "good", "Hot set failed": "critical", "Hot set overdue": "critical", "Waiting for hot set": "warning", "In curing": "warning" } }),
    t("hotSet", "Hot set / permanent set %"),
    t("testedAt", "Tested (IST)"),
  ], { key: "curing", dir: "desc" }, 10),
  "factory-not-linked": def("factory-not-linked", "home", "Not linked", [t("kind", "What", { tones: { "No ERP item": "warning", "Not in the Bobbin Log": "warning", "Unknown drum code": "warning" } }), t("entry", "Entry"), hidden("path"), t("from", "From")], null, 10),
  // Order page (scope key: the production order).
  "factory-order-lines": def("factory-order-lines", "order", "Stage lines", [
    t("stage", "Stage"),
    t("sfgItem", "SFG item"),
    t("sfgCode", "SFG code"),
    n("netQty", "Ordered km", "km"),
    n("doneQty", "Made km", "km"),
    n("balance", "Left km", "km"),
  ], { key: "balance", dir: "desc" }, 10),
  "factory-order-materials": def("factory-order-materials", "order", "Materials", [
    t("name", "Material"),
    t("code", "Item code"),
    n("kgPerKm", "kg per km"),
    n("needKg", "Still needed (kg)"),
    n("stockKg", "Plant stock (kg)"),
    n("receivedKg", "Received in 30 days (kg)"),
  ], { key: "needKg", dir: "desc" }, 10),
  "factory-order-coils": def("factory-order-coils", "order", "Steel coils", [
    t("coil", "Entry", { href: "/factory/steel" }),
    t("coilNo", "Coil no."),
    t("heatNo", "Heat / lot"),
    t("size", "Strip / wire"),
    t("bobbinNo", "Bobbin"),
    n("bobbinKg", "Bobbin kg"),
    hidden("key"),
  ], { key: "bobbinNo", dir: "asc" }, 10),
  "factory-order-cost": def("factory-order-cost", "order", "Stage cost", [
    t("stage", "Stage"),
    t("status", "Cost", { tones: { Fixed: "good", Provisional: "warning" } }),
    t("started", "Started"),
    n("perUnit", "Per unit (Rs)"),
    t("done", "Done / qty"),
    n("soFar", "So far (Rs)"),
    n("full", "In full (Rs)"),
    t("unpriced", "No FIFO price"),
  ], null, 10),
  "factory-order-bom-moved": def("factory-order-bom-moved", "order", "Materials that moved", [t("material", "Material"), n("mc", "MC BOM"), n("prod", "Production"), n("diff", "Change")], { key: "diff", dir: "desc" }, 10),
  "factory-order-items": def("factory-order-items", "order", "Ordered for", [
    hidden("id"),
    t("item", "Contract item", { href: "/factory/items", hrefKey: "id" }),
    t("chain", "Enquiry → quotation → PO → MC"),
    t("party", "Party"),
    t("owner", "Marketing"),
  ], null, 5),
  "factory-order-mails": def("factory-order-mails", "order", "Order copy", [...mailCopyColumns, t("files", "Attachments"), t("how", "Matched on")], { key: "received", dir: "desc" }, 5),
  "factory-order-mc-mails": def("factory-order-mc-mails", "order", "MC mails", [
    t("kind", "Kind", { tones: { "MC no. given": "good", Approved: "good", Request: "warning" } }),
    t("at", "Received (IST)"),
    t("subject", "Subject"),
    hidden("url"),
    t("refs", "Contract / MC"),
  ], { key: "at", dir: "asc" }, 10),
  "factory-order-drawings": def("factory-order-drawings", "order", "Drawings", [t("title", "Drawing"), hidden("url"), t("via", "Linked by")], { key: "title", dir: "asc" }, 5),
  // Ordered item page (scope key: the item id, "<contract>_<slno>").
  "factory-item-calls": def("factory-item-calls", "item", "Inspection calls", [
    t("kind", "Kind"),
    t("no", "Offer / MC no."),
    day("date", "Offered / requested"),
    day("call", "Inspection date proposed"),
    n("qty", "Qty"),
    n("done", "Inspected"),
    n("left", "Left to inspect"),
  ], { key: "call", dir: "asc" }, 10),
  "factory-item-mcs": def("factory-item-mcs", "item", "MC lines", [t("mc", "MC"), n("qty", "Qty"), n("stock", "Stock"), n("offered", "Offered"), n("inspected", "Inspected"), n("di", "DI"), n("billed", "Billed")], null, 10),
  "factory-item-mails": def("factory-item-mails", "item", "Order copy", mailCopyColumns, { key: "received", dir: "desc" }, 5),
  "factory-item-mc-requests": def("factory-item-mc-requests", "item", "MC requests", [
    t("status", "Status", { tones: MC_REQ_TONES }),
    day("requested", "Requested"),
    day("approved", "Approved"),
    t("mcs", "MC no."),
    t("prodOrders", "Production orders"),
    n("days", "Days waiting"),
    t("subject", "Mail subject"),
  ], { key: "requested", dir: "desc" }, 10),
  "factory-item-bills": def("factory-item-bills", "item", "Invoices", [
    t("billNo", "Invoice"),
    day("date", "Date"),
    n("qty", "Qty (item unit)"),
    t("foNo", "FO no."),
    t("transporter", "Transporter"),
    t("lrNo", "LR no."),
    t("truckNo", "Truck"),
    t("toPlace", "To"),
  ], { key: "date", dir: "desc" }, 10),
} satisfies Record<string, TableDef>;
