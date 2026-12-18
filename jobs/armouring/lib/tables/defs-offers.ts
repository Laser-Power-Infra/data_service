import { isPlant } from "../plants.ts";
import { km } from "../format.ts";
import type { loadOfferPlan } from "../sales/data.ts";
import { INSPECTION_LABEL, PART_CHOICE_LABEL, partyOrProject, rupees, whatsappLink } from "../sales/offer-plan.ts";
import { itemId } from "../sales/status.ts";
import type { Row } from "./shared.ts";
import type { ColumnDef, RowsTableDef, TableDef, TableScope } from "./defs.ts";

// Tables of the factory offers pages (10-Dec-26 conversion to the server-side table). Registered in TABLES (defs.ts) by one spread.
// All five are computed from one offer plan (lib/sales/data.ts loadOfferPlan), read through cachedOfferRows (lib/cached.ts).
// scope.key "live" = ready dates from the current Club & Run plan (the page's ?plan=live), else the day's snapshot.

type Plan = Pick<Awaited<ReturnType<typeof loadOfferPlan>>, "contracts" | "entries" | "readiness" | "whatsapp" | "rules">;
export type OfferRows = Record<"contracts" | "lines" | "prodOrders" | "readiness" | "raised", Row[]>;

/** ₹ in lakh, the way the contracts are read: 1 Cr = 100 lakh. */
const lakh = (v: number) => Math.round(v / 1e3) / 100;
const PRIORITY = (p: 1 | 2) => (p === 1 ? "P1 · armouring started" : "P2");

/** Every row of the five offer lists, built from one plan. Missing dates are null (the page shows "Not covered by plan"). */
export function offerRows(plan: Plan): OfferRows {
  const { contracts, entries, readiness, whatsapp, rules } = plan;
  const limit = rupees(rules.partOfferMinValue);
  const who = new Map(contracts.map((c) => [c.contractNo, partyOrProject(c.party, c.poNo)]));
  return {
    contracts: contracts.map((c) => ({
      key: c.contractNo,
      contractNo: c.contractNo,
      priority: PRIORITY(c.priority),
      party: who.get(c.contractNo) ?? null,
      owner: c.owner,
      verdict: c.verdict,
      offerOn: c.offerOn,
      offerStatus: c.lines.every((l) => l.offerStatus === "Not offered") ? "Not offered" : "Part offered",
      offerNos: [...new Set(c.lines.flatMap((l) => l.offerNos))].join(", "),
      slnos: c.lines.map((l) => l.slno).join(","),
      partPick: new Set(c.lines.map((l) => l.partChoice)).size === 1 ? c.lines[0].partChoice : "mixed",
      readyBy: c.lines.every((l) => l.readyBy) ? c.lines.map((l) => l.readyBy!).sort().at(-1)! : null,
      items: c.lines
        .map((l) => `${l.slno} · ${l.item} · ${km(l.toOffer, 2)} ${l.um ?? ""} left · ready ${l.readyBy ?? "not covered by plan"} · offer ${l.offerOn ?? "–"}${l.offerNos.length ? ` · offers ${l.offerNos.join(", ")}` : " · not offered"}`)
        .join("\n"),
      scheme: c.partAllowed ? `Part inspection (≥ ${limit})` : `Full only (< ${limit})`,
      value: lakh(c.value),
      toOffer: c.toOffer,
      fromStock: c.fromStock,
      fromProduction: c.fromProduction,
      offer: c.offer,
      offerValue: lakh(c.offerValue),
      short: c.short,
    })),
    lines: contracts.flatMap((c) =>
      c.lines.map((l) => ({
        key: `${l.contractNo}_${l.slno}`,
        id: itemId(l.contractNo, l.slno),
        contract: `${l.contractNo} / ${l.slno}`,
        contractNo: l.contractNo,
        slno: l.slno,
        priority: PRIORITY(l.priority),
        party: who.get(c.contractNo) ?? null,
        partChoice: l.partChoice,
        inspection: l.inspection,
        inspectionText: INSPECTION_LABEL[l.inspection],
        offerOn: l.offerOn,
        readyBy: l.readyBy,
        qtyOn: l.qtyOn,
        fullDate: l.fullDate,
        partRule: l.partChoice === "auto" ? `Order value: ${l.partOk ? "part allowed" : "full only"}` : PART_CHOICE_LABEL[l.partChoice],
        verdict: c.verdict,
        item: `${l.item} (${l.um ?? "–"})`,
        mcNos: l.mcNos.join(", "),
        offerStatus: l.offerStatus,
        offerNos: l.offerNos.join(", "),
        toOffer: l.toOffer,
        fromStock: l.fromStock,
        clientStock: l.clientStock,
        itemStock: l.itemStock,
        offer: l.offerNow,
        notes: [
          l.dateNote,
          l.pv?.note,
          l.raisedInApp > 0 ? `Raised in app: ${l.raisedInApp} (waiting for ERP)` : "",
          l.requested ? `Request in SFG: ${l.requested}` : "",
          l.prodOrders.length ? `Production orders: ${l.prodOrders.slice(0, 2).map((p) => p.prodOrder).join(", ")}${l.prodOrders.length > 2 ? ` +${l.prodOrders.length - 2} more` : ""}` : "No production order recorded",
          l.noReadyDate.length ? `No ready date: ${l.noReadyDate.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
      })),
    ),
    prodOrders: contracts.flatMap((c) =>
      c.lines.flatMap((l) =>
        l.prodOrders.map((p) => ({
          key: `${p.prodOrder}_${l.contractNo}_${l.slno}`,
          prodOrder: p.prodOrder,
          id: itemId(l.contractNo, l.slno),
          contract: `${l.contractNo} / ${l.slno}`,
          party: who.get(c.contractNo) ?? null,
          verdict: c.verdict,
          stage: p.stage ?? "Not in plan",
          kmLeft: p.kmLeft,
          readyOn: p.readyOn,
          counted: p.counted ? "Counted" : "Not counted",
          why: p.why,
        })),
      ),
    ),
    readiness: readiness.map((r) => {
      const party = partyOrProject(r.party, r.poNo);
      const to = r.owner ? whatsapp[r.owner] : undefined;
      const text = `Offer ${r.offerNo} – ${r.contractNo} / ${r.slno}, ${party ?? ""}, ${r.item}: inspection on ${r.inspectionOn ?? "date not given"} needs ${km(r.need, 2)} ${r.um ?? ""}, only ${km(r.available, 2)} ready by then (short ${km(r.short, 2)}). Expected ready: ${r.readyBy ?? "not covered by plan"}. Please reschedule the inspection with the client or tell the plant.`;
      return {
        key: `${r.offerNo}_${r.contractNo}_${r.slno}`,
        id: itemId(r.contractNo, r.slno),
        contract: `${r.contractNo} / ${r.slno}`,
        status: r.done ? "Inspection done" : r.ready ? "Ready for inspection" : "Not ready by inspection",
        qtyOffered: r.qtyOffered,
        qtyInspected: r.qtyInspected,
        owner: r.owner,
        party,
        item: `${r.item} (${r.um ?? "–"})`,
        offerNo: r.offerNo,
        offerDate: r.offerDate,
        inspectionOn: r.inspectionOn,
        balance: r.balance,
        available: r.done ? null : r.available,
        short: r.done ? null : r.short,
        readyBy: r.done ? null : r.readyBy,
        waLink: r.done || r.ready ? null : whatsappLink(to, text),
        waTo: to ?? null,
      };
    }),
    raised: entries.map((e) => ({
      key: e.id,
      id: itemId(e.contractNo, e.slno),
      contract: `${e.contractNo} / ${e.slno}`,
      party: who.get(e.contractNo) ?? null,
      mcNo: e.mcNo,
      qty: e.qty,
      offerDate: e.offerDate.toISOString().slice(0, 10),
      stockFrom: e.stockFrom,
      status: e.cancelledAt ? "Cancelled" : e.inErp ? "In the ERP copy" : "Waiting for ERP",
      raisedBy: e.raisedBy,
      raisedAt: e.raisedAt.toISOString(),
      note: e.note,
    })),
  };
}

const TONES = { "Raise full offer": "good", "Raise part offer": "good", "Hold: PV better later": "warning", "Wait: full qty needed": "warning", "Nothing ready": "neutral" } as const;
const PRIORITY_TONES = { "P1 · armouring started": "critical", P2: "neutral" } as const;
const STATUS_TONES = { "Not offered": "warning", "Part offered": "neutral" } as const;
const ITEMS = "/factory/items";

/** One computed offers table: its slice of the plan for the plant in `scope.machine`. */
const def = (name: string, title: string, slice: keyof OfferRows, columns: ColumnDef[], defaultSort: RowsTableDef["defaultSort"]): RowsTableDef => ({
  name,
  title,
  columns,
  defaultSort,
  defaultSize: 25,
  rows: async ({ machine, key }: TableScope) => {
    const plant = machine.toLowerCase();
    if (!isPlant(plant)) return [];
    // Dynamic: lib/cached.ts pulls in next/cache, which the table tests must not load.
    const { cachedOfferRows } = await import("../cached.ts");
    return (await cachedOfferRows(plant, key === "live"))[slice];
  },
});

export const OFFERS_TABLES = {
  "offers-contracts": def(
    "offers-contracts",
    "By contract",
    "contracts",
    [
      { key: "key", label: "Row", kind: "text", hidden: true },
      { key: "slnos", label: "Lines", kind: "text", hidden: true },
      { key: "partPick", label: "Part qty", kind: "text", hidden: true },
      { key: "priority", label: "Priority", kind: "text", tones: PRIORITY_TONES },
      { key: "contractNo", label: "Contract", kind: "text" },
      { key: "party", label: "Party / project", kind: "text" },
      { key: "owner", label: "Marketing", kind: "text" },
      { key: "verdict", label: "Proposal", kind: "text", tones: TONES },
      { key: "offerOn", label: "Proposed offer date", kind: "day" },
      { key: "readyBy", label: "Expected ready (all items)", kind: "day" },
      { key: "offerStatus", label: "Offer status", kind: "text", tones: STATUS_TONES },
      { key: "offerNos", label: "Offer nos.", kind: "text" },
      { key: "items", label: "Items: slno · item · left · expected ready · proposed offer", kind: "text" },
      { key: "scheme", label: "Scheme", kind: "text" },
      { key: "value", label: "Order value ₹ lakh", kind: "number", format: "plain" },
      { key: "toOffer", label: "Left to offer", kind: "number", format: "km" },
      { key: "fromStock", label: "In stock now", kind: "number", format: "km" },
      { key: "fromProduction", label: "Ready by inspection day", kind: "number", format: "km" },
      { key: "offer", label: "Offer qty", kind: "number", format: "km" },
      { key: "offerValue", label: "Offer value ₹ lakh", kind: "number", format: "plain" },
      { key: "short", label: "Short", kind: "number", format: "km" },
    ],
    { key: "priority", dir: "asc" },
  ),
  "offers-lines": def(
    "offers-lines",
    "Offer lines",
    "lines",
    [
      { key: "key", label: "Row", kind: "text", hidden: true },
      { key: "id", label: "Item id", kind: "text", hidden: true },
      { key: "contractNo", label: "Contract no.", kind: "text", hidden: true },
      { key: "slno", label: "Sl no.", kind: "number", hidden: true },
      { key: "partChoice", label: "Part choice", kind: "text", hidden: true },
      { key: "inspection", label: "Inspection choice", kind: "text", hidden: true },
      { key: "priority", label: "Priority", kind: "text", tones: PRIORITY_TONES },
      { key: "party", label: "Party / project", kind: "text" },
      { key: "contract", label: "Contract / line", kind: "text", href: ITEMS, hrefKey: "id" },
      { key: "verdict", label: "Proposal today", kind: "text", tones: TONES },
      { key: "item", label: "Item (unit)", kind: "text" },
      { key: "readyBy", label: "Expected ready (full qty)", kind: "day" },
      { key: "offerOn", label: "Proposed offer date", kind: "day" },
      { key: "qtyOn", label: "Qty on that date", kind: "number", format: "km" },
      { key: "fullDate", label: "Full qty offer date", kind: "day" },
      { key: "inspectionText", label: "Inspection", kind: "text", tones: { "Inspection required": "neutral", "Inspection waived": "warning" } },
      { key: "partRule", label: "Part offer rule", kind: "text", tones: { "Part offer acceptable": "good", "Part offer not acceptable": "warning" } },
      { key: "offerStatus", label: "Offer status", kind: "text", tones: STATUS_TONES },
      { key: "offerNos", label: "Offer nos.", kind: "text" },
      { key: "mcNos", label: "Open MC", kind: "text" },
      { key: "toOffer", label: "Left to offer", kind: "number", format: "km" },
      { key: "fromStock", label: "Own MC stock", kind: "number", format: "km" },
      { key: "clientStock", label: "Same client stock (item)", kind: "number", format: "km" },
      { key: "itemStock", label: "All stock (item)", kind: "number", format: "km" },
      { key: "offer", label: "Offer qty today", kind: "number", format: "km" },
      { key: "notes", label: "Notes", kind: "text" },
    ],
    { key: "priority", dir: "asc" },
  ),
  "offers-prod-orders": def(
    "offers-prod-orders",
    "Production orders",
    "prodOrders",
    [
      { key: "id", label: "Item id", kind: "text", hidden: true },
      { key: "prodOrder", label: "Production order", kind: "text", href: "/factory/orders" },
      { key: "contract", label: "Contract / line", kind: "text", href: ITEMS, hrefKey: "id" },
      { key: "party", label: "Party / project", kind: "text" },
      { key: "verdict", label: "Proposal", kind: "text", tones: TONES },
      { key: "stage", label: "Stage", kind: "text" },
      { key: "kmLeft", label: "km left", kind: "number", format: "km" },
      { key: "readyOn", label: "Ready on (Club & Run)", kind: "day" },
      { key: "counted", label: "In this offer", kind: "text", tones: { Counted: "good", "Not counted": "neutral" } },
      { key: "why", label: "Why", kind: "text" },
    ],
    { key: "readyOn", dir: "asc" },
  ),
  "offers-readiness": def(
    "offers-readiness",
    "Offers vs readiness",
    "readiness",
    [
      { key: "id", label: "Item id", kind: "text", hidden: true },
      { key: "waLink", label: "WhatsApp link", kind: "text", hidden: true },
      { key: "waTo", label: "WhatsApp no.", kind: "text", hidden: true },
      { key: "status", label: "Status", kind: "text", tones: { "Not ready by inspection": "critical", "Ready for inspection": "good", "Inspection done": "neutral" } },
      { key: "owner", label: "Account holder", kind: "text" },
      { key: "party", label: "Party / project", kind: "text" },
      { key: "contract", label: "Contract / line", kind: "text", href: ITEMS, hrefKey: "id" },
      { key: "item", label: "Item", kind: "text" },
      { key: "offerNo", label: "Offer no.", kind: "text" },
      { key: "offerDate", label: "Offered on", kind: "day" },
      { key: "inspectionOn", label: "Inspection date", kind: "day" },
      { key: "qtyOffered", label: "Offered", kind: "number", format: "km" },
      { key: "qtyInspected", label: "Inspected", kind: "number", format: "km" },
      { key: "balance", label: "To inspect", kind: "number", format: "km" },
      { key: "available", label: "Material by then", kind: "number", format: "km" },
      { key: "short", label: "Short", kind: "number", format: "km" },
      { key: "readyBy", label: "Expected ready", kind: "day" },
    ],
    { key: "inspectionOn", dir: "asc" },
  ),
  "offers-raised": def(
    "offers-raised",
    "Offers raised in the app",
    "raised",
    [
      { key: "key", label: "Entry", kind: "number", hidden: true },
      { key: "id", label: "Item id", kind: "text", hidden: true },
      { key: "contract", label: "Contract / line", kind: "text", href: ITEMS, hrefKey: "id" },
      { key: "party", label: "Party / project", kind: "text" },
      { key: "mcNo", label: "MC no.", kind: "text" },
      { key: "qty", label: "Qty", kind: "number", format: "km" },
      { key: "offerDate", label: "Offer date", kind: "day" },
      { key: "stockFrom", label: "Stock from", kind: "text" },
      { key: "status", label: "Status", kind: "text", tones: { "Waiting for ERP": "warning", "In the ERP copy": "good", Cancelled: "neutral" } },
      { key: "raisedBy", label: "Raised by", kind: "text" },
      { key: "raisedAt", label: "Raised (IST)", kind: "time" },
      { key: "note", label: "Note", kind: "text" },
    ],
    { key: "raisedAt", dir: "desc" },
  ),
} satisfies Record<string, TableDef>;
