// Drum purchase tables (docs/club-and-run-drum-purchase-developer-guide.md, phases 1–2). Signed-in readers only.
// `scope.machine` is the plant upper-cased ("KGP" / "DHULAGORI").
import type { ColumnDef, RowsTableDef, TableScope } from "./defs.ts";
import type { PageSize, Row } from "./shared.ts";
import type { DpPlant } from "../drum-purchase/settings.ts";

const plantOf = (s: TableScope): DpPlant => (s.machine.toLowerCase() === "dhulagori" ? "dhulagori" : "kgp");
const def = (name: string, title: string, columns: ColumnDef[], defaultSort: RowsTableDef["defaultSort"], rows: (s: TableScope) => Promise<Row[]>, defaultSize: PageSize = 25): RowsTableDef => ({ name, title, columns, defaultSort, defaultSize, roles: [], rows });
const r1 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);
const STATUS = { tones: { "Short – late": "critical", "Short – order today": "critical", Short: "warning", "Stock unknown": "warning", "Above plan": "neutral", Covered: "good" } } as const;

export const DRUM_TABLES = {
  "dp-board": def(
    "dp-board",
    "Flange requirement",
    [
      { key: "flange", label: "Flange", kind: "text" },
      { key: "status", label: "Status", kind: "text", ...STATUS },
      { key: "need", label: "Need (flanges)", kind: "number", format: "int" },
      { key: "stock", label: "Stock here (ERP)", kind: "number", format: "plain" },
      { key: "sheetStock", label: "Drum Stock sheet", kind: "number", format: "plain" },
      { key: "otherStock", label: "Other plant (ERP)", kind: "number", format: "plain" },
      { key: "transferIn", label: "Transfer in", kind: "number", format: "int" },
      { key: "toBuy", label: "To buy", kind: "number", format: "int" },
      { key: "open", label: "Open requisitions", kind: "number", format: "plain" },
      { key: "purchase", label: "Still to arrange", kind: "number", format: "int" },
      { key: "awaiting", label: "System indent awaiting approval", kind: "number", format: "int" },
      { key: "spare", label: "Above need", kind: "number", format: "plain" },
      { key: "readyBy", label: "First drum ready by", kind: "day" },
      { key: "needBy", label: "Flanges needed by", kind: "day" },
      { key: "leadDays", label: "Delivery days", kind: "number", format: "int" },
      { key: "orderBy", label: "Order by", kind: "day" },
      { key: "orders", label: "Orders", kind: "text" },
      { key: "code", label: "Item code", kind: "text" },
    ],
    null, // late first, as the board ranks them
    async (s) => {
      const { loadBoard } = await import("../drum-purchase/data.ts");
      return (await loadBoard(plantOf(s))).rows.map((r) => ({
        flange: r.name, status: r.status, need: r.need, stock: r1(r.stock), sheetStock: r.sheetStock, otherStock: r1(r.otherStock), transferIn: r.transferIn, toBuy: r.toBuy, open: r1(r.open), purchase: r.purchase, awaiting: r.awaiting || null,
        spare: r1(r.spare), readyBy: r.readyBy, needBy: r.needBy, leadDays: r.leadDays, orderBy: r.orderBy, orders: r.refs, code: r.code,
      }));
    },
  ),
  "dp-missing": def(
    "dp-missing",
    "Wrong BOM",
    [
      { key: "drumSize", label: "Drum", kind: "text" },
      { key: "drumCode", label: "Drum code", kind: "text" },
      { key: "drums", label: "Drums to make", kind: "number", format: "int" },
      { key: "readyBy", label: "Ready by", kind: "day" },
      { key: "orders", label: "Order", kind: "text" },
      { key: "who", label: "Status", kind: "text" },
    ],
    { key: "readyBy", dir: "asc" },
    async (s) => {
      const { loadBoard } = await import("../drum-purchase/data.ts");
      return (await loadBoard(plantOf(s))).missing.map((m) => ({ drumSize: m.drumSize, drumCode: m.drumCode ?? "–", drums: m.drums, readyBy: m.readyBy, orders: m.orders, who: m.who }));
    },
    10,
  ),
  "dp-requisitions": def(
    "dp-requisitions",
    "Requisitions",
    [
      { key: "reqNo", label: "Req. no", kind: "number", format: "plain" },
      { key: "date", label: "Date", kind: "day" },
      { key: "requester", label: "Requested by", kind: "text" },
      { key: "item", label: "Item", kind: "text" },
      { key: "itemCode", label: "Item code", kind: "text" },
      { key: "mcNo", label: "MC no", kind: "text" },
      { key: "qty", label: "Qty", kind: "number", format: "plain" },
      { key: "delivered", label: "Delivered", kind: "number", format: "plain" },
      { key: "balance", label: "Balance", kind: "number", format: "plain" },
      { key: "status", label: "Status", kind: "text", tones: { PENDING: "warning", CLOSED: "good", "(blank)": "neutral" } },
      { key: "approval", label: "Approval", kind: "text", tones: { APPROVED: "good", CANCELLED: "critical", "Not approved": "warning" } },
      { key: "check", label: "Against plan", kind: "text", tones: { "Plan-backed": "good", "Plan (system indent)": "good", Extra: "warning", "No card need": "neutral", "Item not matched": "neutral" } },
      { key: "approvedBy", label: "Approved by", kind: "text" },
      { key: "reason", label: "Reason (extra)", kind: "text" },
      { key: "remarks", label: "Remarks", kind: "text" },
      { key: "note", label: "Import note", kind: "text" },
      { key: "source", label: "Source", kind: "text" },
    ],
    { key: "reqNo", dir: "desc" },
    async (s) => {
      const { requisitionRows } = await import("../drum-purchase/data.ts");
      return requisitionRows(plantOf(s));
    },
  ),
  "dp-approvals": def(
    "dp-approvals",
    "System indents awaiting approval",
    [
      { key: "reqNo", label: "Indent no", kind: "number", format: "plain" },
      { key: "date", label: "Raised", kind: "day" },
      { key: "item", label: "Flange", kind: "text" },
      { key: "itemCode", label: "Item code", kind: "text" },
      { key: "qty", label: "Qty", kind: "number", format: "plain" },
      { key: "remarks", label: "When", kind: "text" },
      { key: "check", label: "Against plan", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
      { key: "approval", label: "Approval", kind: "text" },
    ],
    { key: "reqNo", dir: "asc" },
    async (s) => {
      const { requisitionRows } = await import("../drum-purchase/data.ts");
      return (await requisitionRows(plantOf(s))).filter((r) => r.source === "auto" && r.approval === "Not approved");
    },
    10,
  ),
  "dp-vendor-rules": def(
    "dp-vendor-rules",
    "Vendors and delivery times",
    [
      { key: "vendor", label: "Vendor", kind: "text" },
      { key: "itemGroup", label: "Item", kind: "text" },
      { key: "plant", label: "Plant", kind: "text" },
      { key: "priority", label: "Priority", kind: "number", format: "int" },
      { key: "speed", label: "Speed", kind: "text" },
      { key: "lead", label: "Delivery time", kind: "text" },
      { key: "capPerDay", label: "Capacity / day", kind: "number", format: "plain" },
      { key: "moq", label: "MOQ", kind: "text" },
      { key: "note", label: "Note", kind: "text" },
      { key: "updatedBy", label: "Updated by", kind: "text" },
    ],
    null,
    async () => {
      const { dbFor } = await import("../db.ts");
      const { PLANT_NAME } = await import("../drum-purchase/settings.ts");
      const rows = await dbFor("kgp").dpVendorRule.findMany({ orderBy: [{ itemGroup: "asc" }, { plant: "asc" }, { priority: "asc" }] });
      return rows.map((r) => ({
        vendor: r.vendor, itemGroup: r.itemGroup, plant: PLANT_NAME[r.plant as DpPlant] ?? r.plant, priority: r.priority, speed: r.speed, capPerDay: r.capPerDay,
        lead: r.leadDays === null ? "default" : r.perQty ? `${r.leadDays} days per ${r.perQty}` : `${r.leadDays} days`, moq: r.moq === null ? null : `${r.moq} ${r.moqUnit ?? ""}`.trim(), note: r.note, updatedBy: r.updatedBy,
      }));
    },
  ),
  "dp-drum-bom": def(
    "dp-drum-bom",
    "Drum BOM",
    [
      { key: "drumCode", label: "Drum code", kind: "text" },
      { key: "drumName", label: "Drum", kind: "text" },
      { key: "itemCode", label: "Item code", kind: "text" },
      { key: "item", label: "Item", kind: "text" },
      { key: "kind", label: "Kind", kind: "text" },
      { key: "qtyPerDrum", label: "Per drum", kind: "number", format: "plain" },
      { key: "confirmedBy", label: "Confirmed by", kind: "text" },
    ],
    { key: "drumCode", dir: "asc" },
    async () => {
      const { dbFor } = await import("../db.ts");
      const d = dbFor("kgp");
      const [bom, items] = await Promise.all([d.dpDrumBom.findMany(), d.dpItem.findMany()]);
      const item = new Map(items.map((i) => [i.code, i]));
      return bom.map((b) => ({ drumCode: b.drumCode, drumName: b.drumName, itemCode: b.itemCode, item: item.get(b.itemCode)?.name ?? "–", kind: item.get(b.itemCode)?.kind ?? "–", qtyPerDrum: b.qtyPerDrum, confirmedBy: b.confirmedBy ?? "to confirm (Sambhu)" }));
    },
  ),
  "dp-items": def(
    "dp-items",
    "Items and ERP stock",
    [
      { key: "code", label: "Item code", kind: "text" },
      { key: "name", label: "Item", kind: "text" },
      { key: "kind", label: "Kind", kind: "text" },
      { key: "flange", label: "Flange (dia × thick C)", kind: "text" },
      { key: "kgp", label: "Kharagpur stock", kind: "number", format: "plain" },
      { key: "pp", label: "Poly Park stock", kind: "number", format: "plain" },
      { key: "unit", label: "Unit", kind: "text" },
    ],
    { key: "code", dir: "asc" },
    async () => {
      const { dbFor } = await import("../db.ts");
      const d = dbFor("kgp");
      const [items, stock] = await Promise.all([d.dpItem.findMany(), d.dpStock.findMany({ where: { source: "erp" } })]);
      const q = new Map(stock.map((s) => [`${s.plant}|${s.itemCode}`, s.qty]));
      return items.map((i) => ({ code: i.code, name: i.name, kind: i.kind, flange: i.flangeKey, kgp: r1(q.get(`kgp|${i.code}`) ?? null), pp: r1(q.get(`dhulagori|${i.code}`) ?? null), unit: i.unit }));
    },
  ),
  "dp-order-drums": def(
    "dp-order-drums",
    "Drum per contract + item",
    [
      { key: "key", label: "Contract + item", kind: "text" },
      { key: "packLength", label: "Pack length (m)", kind: "number", format: "plain" },
      { key: "drumType", label: "Drum type", kind: "text" },
      { key: "drumCode", label: "Drum code", kind: "text" },
      { key: "drumName", label: "Drum", kind: "text" },
      { key: "outerFlag", label: "Outer batten", kind: "text", tones: { "Not decided": "warning", "NOT REQUIRED": "neutral" } },
    ],
    { key: "key", dir: "desc" },
    async () => {
      const { dbFor } = await import("../db.ts");
      const rows = await dbFor("kgp").dpOrderDrum.findMany();
      // AU blank = not decided, never "not required" (guide 5B.3).
      return rows.map((r) => ({ key: r.key, packLength: r.packLength, drumType: r.drumType, drumCode: r.drumCode, drumName: r.drumName, outerFlag: r.outerFlag ?? "Not decided" }));
    },
  ),
  "dp-production": def(
    "dp-production",
    "Production entry check",
    [
      { key: "day", label: "Day", kind: "day" },
      { key: "month", label: "Month", kind: "text" },
      { key: "flange", label: "Flange", kind: "text" },
      { key: "status", label: "Status", kind: "text", tones: { Matched: "good", "Production entry missing": "critical", "Flanges not issued": "warning", "Entered at the other plant": "neutral" } },
      { key: "flangesIssued", label: "Flanges issued (PROD)", kind: "number", format: "plain" },
      { key: "perDrum", label: "Per drum", kind: "number", format: "plain" },
      { key: "byFlanges", label: "Drums by flanges", kind: "number", format: "plain" },
      { key: "drums", label: "Drums entered (PROD)", kind: "number", format: "plain" },
      { key: "withoutEntry", label: "Drums without entry", kind: "number", format: "plain" },
      { key: "drumCodes", label: "Drum codes entered", kind: "text" },
      { key: "code", label: "Flange code", kind: "text" },
    ],
    null, // latest day first
    async (s) => {
      const { loadProductionCheck } = await import("../drum-purchase/production.ts");
      return (await loadProductionCheck(plantOf(s))).rows.map((r) => ({
        day: r.day, month: r.month, flange: r.flangeName, status: r.status, flangesIssued: r.flangesIssued, perDrum: r.perDrum, byFlanges: r.byFlanges, drums: r.drums, withoutEntry: r.withoutEntry, drumCodes: r.drumCodes || "–", code: r.flange,
      }));
    },
    50,
  ),
  "dp-flags": def(
    "dp-flags",
    "Wrong entries flagged",
    [
      { key: "day", label: "Day", kind: "day" },
      { key: "plant", label: "Plant", kind: "text" },
      { key: "status", label: "Flag", kind: "text", tones: { "Production entry missing": "critical", "Flanges not issued": "warning", "Entered at the other plant": "neutral" } },
      { key: "flange", label: "Flange", kind: "text" },
      { key: "drums", label: "Drums entered", kind: "number", format: "plain" },
      { key: "drumCodes", label: "Drum codes", kind: "text" },
      { key: "flangesIssued", label: "Flanges issued", kind: "number", format: "plain" },
      { key: "perDrum", label: "Per drum", kind: "number", format: "plain" },
      { key: "withoutEntry", label: "Drums off", kind: "number", format: "plain" },
      { key: "what", label: "What it means", kind: "text" },
      { key: "month", label: "Month", kind: "text" },
    ],
    null, // latest day first
    async () => {
      const { loadProductionCheck } = await import("../drum-purchase/production.ts");
      const { PLANT_NAME } = await import("../drum-purchase/settings.ts");
      const all = [...(await loadProductionCheck("kgp")).rows, ...(await loadProductionCheck("dhulagori")).rows].filter((r) => r.status !== "Matched");
      all.sort((a, b) => b.day.localeCompare(a.day) || a.flangeName.localeCompare(b.flangeName));
      const other = (p: DpPlant) => PLANT_NAME[p === "kgp" ? "dhulagori" : "kgp"];
      return all.map((r) => ({
        day: r.day, plant: PLANT_NAME[r.plant], status: r.status, flange: r.flangeName, drums: r.drums, drumCodes: r.drumCodes || "–", flangesIssued: r.flangesIssued, perDrum: r.perDrum, withoutEntry: r.withoutEntry, month: r.month,
        what:
          r.status === "Entered at the other plant"
            ? r.withoutEntry < 0 ? `Drums entered here; their flanges issued at ${other(r.plant)}` : `Flanges issued here; the drums entered at ${other(r.plant)}`
            : r.status === "Flanges not issued" ? `Drums entered without their flanges issued, or the drum BOM is not ${r.perDrum} per drum (Sambhu to confirm)`
            : "Flanges issued to drum assembly with no drum production entry",
      }));
    },
    50,
  ),
  "dp-production-unmapped": def(
    "dp-production-unmapped",
    "Drums made with no flange in the BOM",
    [
      { key: "plant", label: "Plant", kind: "text" },
      { key: "code", label: "Drum code", kind: "text" },
      { key: "name", label: "Drum", kind: "text" },
      { key: "drums", label: "Drums entered", kind: "number", format: "plain" },
      { key: "first", label: "First", kind: "day" },
      { key: "last", label: "Last", kind: "day" },
      { key: "erp", label: "ERP flange issues point to", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
    ],
    { key: "drums", dir: "desc" },
    async (s) => {
      const { loadProductionCheck } = await import("../drum-purchase/production.ts");
      const { WRONG_BOM } = await import("../drum-purchase/data.ts");
      const { PLANT_NAME } = await import("../drum-purchase/settings.ts");
      const list = s.machine === "ALL" ? [...(await loadProductionCheck("kgp")).unmapped, ...(await loadProductionCheck("dhulagori")).unmapped] : (await loadProductionCheck(plantOf(s))).unmapped;
      return list.map((u) => ({ plant: PLANT_NAME[u.plant], code: u.code, name: u.name, drums: r1(u.drums), first: u.first, last: u.last, erp: u.suggestedName ? `${u.suggestedName} (${u.explained} of ${r1(u.drums)} drums; counted on it above)` : "no clear flange: not checked", status: WRONG_BOM }));
    },
    10,
  ),
} satisfies Record<string, RowsTableDef>;
