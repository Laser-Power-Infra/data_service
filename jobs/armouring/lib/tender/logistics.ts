// Merged from laser-tender (11-Dec-26) as it was: logistics rules (Puja's guides 00, 01, 13). Used by lib/tables/defs-tender.ts.
// Laser logistics (Puja's developer guides 00 and 01, 1 Dec 2026, and her answers of 4 Dec 2026): pure rules over the ERP tables.
// Dates are ISO calendar dates ("2026-12-04"). Sales side only: the ERP feed has no purchase orders yet, so purchase terms are not built.
/** One ERP row as the SFG Data API gives it (laser-tender lib/sfgApi.ts). */
export type SfgRow = Record<string, string | null>;

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const num = (v: string | null | undefined) => Number(v ?? 0) || 0;
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
export const isoDate = (v: string | null | undefined) => (v ? v.slice(0, 10) : "");
export const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 864e5);

export interface Decision { who: string; source: string; mismatch: string }
// shortcut: "freight in the offer" = the contract's UNIT_FREIGHT_RATE > 0; switch to the quotation's freight term once the ERP feed carries it.
/** Who books the truck (Puja, 4 Dec): Laser on FOR, or when freight is in the price; the customer only on EX with freight excluded.
 *  EX with freight in the price = "Check terms" (never decided silently). A requisition for the DI means Laser is booking, whatever the terms. */
export function bookingDecision(contract: SfgRow | undefined, hasRequisition = false): Decision {
  const b = (contract?.FREIGHT_BASIS ?? "").trim().toUpperCase(), freightInPrice = num(contract?.UNIT_FREIGHT_RATE) > 0;
  const [who, source] = !contract ? ["Contract not open in ERP", ""]
    : b.startsWith("FOR") ? ["Laser", "contract"]
    : b.startsWith("EX") ? (freightInPrice ? ["Check terms", "contract EX, freight in price"] : ["Customer", "contract"])
    : b === "CIF" ? ["Export", "contract"] : [`Unknown (${b || "no basis"})`, "contract"];
  if (hasRequisition) return { who: "Laser booking", source: "requisition", mismatch: who === "Laser" ? "" : `TERMS SAY ${who.toUpperCase()}` };
  return { who, source, mismatch: "" };
}

/** ORDER_PLAN_SCH "28-FEB-25-25.7,30-APR-25-94.238" -> [{date, qty}] sorted by date. */
export function parseSchedule(sch: string | null | undefined): { date: string; qty: number }[] {
  const out = [...(sch ?? "").matchAll(/(\d{1,2})-([A-Z]{3})-(\d{2})-([\d.]+)/gi)]
    .filter(m => MONTHS.includes(m[2].toUpperCase()))
    .map(m => ({ date: iso(2000 + Number(m[3]), MONTHS.indexOf(m[2].toUpperCase()) + 1, Number(m[1])), qty: Number(m[4]) }));
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/** The next delivery date not yet covered by what is billed. Falls back to "WITHIN dd-mm-yyyy" in DELIVERY_TERMS. */
export function nextDue(sch: string | null | undefined, billed: number, deliveryTerms: string | null | undefined): string | null {
  const lots = parseSchedule(sch);
  let cum = 0;
  for (const l of lots) { cum += l.qty; if (cum > billed + 1e-6) return l.date; }
  if (lots.length) return lots[lots.length - 1].date;
  const m = /(\d{1,2})[-./](\d{1,2})[-./](\d{4})/.exec(deliveryTerms ?? "");
  return m ? iso(Number(m[3]), Number(m[2]), Number(m[1])) : null;
}

/** Laser's off days besides Sundays: the LP holiday list (oracle_hr_holiday). */
export const holidays = (rows: SfgRow[]) => new Set(rows.filter(r => r.ENTITY === "LP").map(r => isoDate(r.HOLIDAY_DATE)));
const workdayOnOrBefore = (d: string, off: Set<string>) => { while (new Date(d).getUTCDay() === 0 || off.has(d)) d = addDays(d, -1); return d; };
// shortcut: in-transit days default to 0 (no route table in any feed yet, likely the RATE CHART sheet); pass them in once shared.
/** Puja, 4 Dec: truck needed = delivery date - in-transit days, moved back over Sundays and holidays. */
export const truckNeededBy = (delivery: string, off: Set<string>, intransitDays = 0) => workdayOnOrBefore(addDays(delivery, -intransitDays), off);
/** Book by = the working day before the truck is needed (the auction is posted the day before). */
export const bookBy = (truckNeeded: string, off: Set<string>) => workdayOnOrBefore(addDays(truckNeeded, -1), off);

const byKey = (rows: SfgRow[], key: (r: SfgRow) => string) => new Map(rows.map(r => [key(r), r]));

/** "4-Jun-2025" / "3-Dec-26" / "04-DEC-2026" -> ISO, or "" when unreadable. */
export function parseDmy(v: string | null | undefined): string {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/.exec((v ?? "").trim());
  const mon = m ? MONTHS.indexOf(m[2].toUpperCase()) : -1;
  return m && mon >= 0 ? iso(m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]), mon + 1, Number(m[1])) : "";
}

type SheetRow = Record<string, string>;
/** Sheet headers carry line breaks ("TRUCK TYPE\n(ERP)"): look columns up with whitespace collapsed. */
const cols = (d: SheetRow) => { const o: SheetRow = {}; for (const [k, v] of Object.entries(d)) o[k.replace(/\s+/g, " ").trim()] = v; return o; };

export interface Requisition { company: string; reqNo: string; loading: string; unloading: string; trucks: string; truckType: string; urgency: string; status: string;
  reqDate: string; reqDateText: string; requisitionBy: string; diNos: string[]; party: string; items: string; drums: string; weightMt: string; fo: string;
  /** full address with the contact person and number in one cell (Puja, 16-Dec-26) */
  loadingAddress: string; unloadingAddress: string; drumType: string; drumSize: string; weightPerDrumKg: string; dalaLengthFt: string }
/** A full address and its contact (name@number) in one cell; the contact is not repeated when the address already holds it. */
function withContact(address?: string, contact?: string): string {
  const a = (address ?? "").replace(/\s+/g, " ").replace(/^"|"$/g, "").trim(), k = (contact ?? "").replace(/@/g, " ").replace(/\s+/g, " ").trim();
  const digits = k.replace(/\D/g, "");
  if (!k || (digits.length >= 10 && a.replace(/\D/g, "").includes(digits.slice(-10)))) return a;
  return a ? `${a} | Contact: ${k}` : `Contact: ${k}`;
}

/** MERGE ALL REQUIREMENT rows of the truck sheet; FO from the row itself or from REQ VS FREIGHT ORDER (first column = REQ NO). */
export function requisitions(merge: SheetRow[], reqVsFo: SheetRow[]): Requisition[] {
  const foByReq = new Map<string, string>();
  for (const r of reqVsFo) { const c = cols(r), req = (c.b ?? "").trim(); if (req && c["FO NO"]) foByReq.set(req, [foByReq.get(req), c["FO NO"].trim()].filter(Boolean).join(", ")); }
  return merge.map(cols).filter(c => c["REQ NO"]).map(c => ({
    company: c.col_1 ?? "", reqNo: c["REQ NO"].trim(), loading: c["LOADING AREA(ERP)"] ?? "", unloading: c["UNLOADING AREA (ERP)"] ?? "",
    trucks: c["NO OF TRUCKS"] ?? "", truckType: c["TRUCK TYPE (ERP)"] ?? "", urgency: c.URGENCY ?? "", status: (c["CANCELLATION STATUS"] ?? "").trim().toUpperCase(),
    reqDate: parseDmy(c["REQUIREMENT DATE"]), reqDateText: c["REQUIREMENT DATE"] ?? "", requisitionBy: c["REQUISITION BY"] ?? "",
    diNos: (c["ERP DI NO"] ?? "").toUpperCase().match(/D\d+Y-\d+/g) ?? [], party: c["PARTY NAME"] ?? c["PROJECT NAME"] ?? "", items: c.ITEMS ?? "",
    drums: c["NO OF DRUMS"] ?? "", weightMt: c["APPROX MATERIAL WAIT(MT)"] ?? "",
    // the sheet's two "CONTACT PERSON NAME@NUMBER" columns: the first beside loading, the second (stored as _2) beside unloading
    loadingAddress: withContact(c["LOADING POINT FULL ADDRESS (WITH CONTACT DETAILS)"], c["CONTACT PERSON NAME@NUMBER"]),
    unloadingAddress: withContact(c["UNLOADING POINT FULL ADDRESS (WITH CONTACT DETAILS)"], c["CONTACT PERSON NAME@NUMBER_2"]),
    drumType: c["DRUM TYPE"] ?? "", drumSize: c["DRUM SIZE"] ?? "", weightPerDrumKg: c["WEIGHT PER DRUM(APPROX) KG"] ?? "", dalaLengthFt: c["DALA LENGTH (FT)"] ?? "",
    fo: (c["FO NO"] || c["FO NO (USE @ IF MULTIPLE)"] || foByReq.get(c["REQ NO"].trim()) || "").trim(),
  }));
}

/** guide 00 §5.1 planning filter: CANCELLATION STATUS = PENDING, FO NO blank, REQUIREMENT DATE tomorrow or earlier. Oldest first. */
export const planning = (reqs: Requisition[], today: string) =>
  reqs.filter(r => r.status === "PENDING" && !r.fo && r.reqDate && r.reqDate <= addDays(today, 1)).sort((a, b) => a.reqDate.localeCompare(b.reqDate));

/** The requisition(s) that name a DI, for the gap check on Ready to ship. Cancelled ones do not count. */
export function requisitionsByDi(reqs: Requisition[]): Map<string, Requisition[]> {
  const m = new Map<string, Requisition[]>();
  for (const r of reqs) if (!r.status.startsWith("CANCEL")) for (const di of r.diNos) m.set(di, [...(m.get(di) ?? []), r]);
  return m;
}

export interface ReadyRow { diNo: string; diDate: string; daysSinceDi: number; party: string; item: string; contract: string; freightBasis: string; who: string; source: string;
  diQty: number; balance: number; um: string; reqNo: string; requisitionBy: string; fo: string; truckNeeded: string; bookBy: string; gap: string }
/** DIs made but not yet invoiced (oracle_balance_inv_ag_di), with who books the truck and the requisition that names the DI.
 *  Truck needed = the requisition's requirement date, else the contract's next delivery date (moved over off days).
 *  gap (report only, nothing is sent): NO REQUISITION when Laser books, NO FO YET, CHECK TERMS, or a requisition against terms that say otherwise. */
export function readyToShip(dis: SfgRow[], contracts: SfgRow[], today: string, off: Set<string>, reqByDi?: Map<string, Requisition[]>): ReadyRow[] {
  const c = byKey(contracts, r => `${r.VRNO}|${r.SLNO}`);
  const rank = (r: ReadyRow) => (r.gap.includes("NO REQUISITION") ? 0 : r.gap ? 1 : r.who.startsWith("Laser") ? 2 : 3);
  return dis.map(d => {
    const k = c.get(`${d.CONTRACT_NO}|${d.CONTRACT_SLNO}`);
    const diDate = isoDate(d.DI_DATE);
    const reqs = reqByDi?.get((d.DI_NO ?? "").toUpperCase()) ?? [];
    const { who, source, mismatch } = bookingDecision(k, reqs.length > 0);
    const fo = reqs.map(r => r.fo).filter(Boolean).join(", ");
    const reqDate = reqs.map(r => r.reqDate).filter(Boolean).sort()[0];
    const due = k ? nextDue(k.ORDER_PLAN_SCH, num(k.BILLED), k.DELIVERY_TERMS) : null;
    const truckNeeded = reqDate ?? (due && who.startsWith("Laser") ?truckNeededBy(due, off) : "");
    const gaps = !reqByDi ? [] : [who === "Laser" && "NO REQUISITION", reqs.length && !fo && "NO FO YET", who === "Check terms" && "CHECK TERMS", mismatch];
    return {
      diNo: d.DI_NO ?? "", diDate, daysSinceDi: diDate ? daysBetween(diDate, today) : 0, party: d.ACC_NAME ?? "", item: (d.ITEM_NAME ?? "").trim(),
      contract: d.CONTRACT_NO ?? "", freightBasis: k?.FREIGHT_BASIS ?? "", who, source, diQty: num(d.DI_QTY), balance: num(d.BAL_TO_SALE), um: d.AUM ?? "",
      reqNo: reqs.map(r => r.reqNo).join(", "), requisitionBy: [...new Set(reqs.map(r => r.requisitionBy).filter(Boolean))].join(", "), fo,
      truckNeeded, bookBy: truckNeeded ? bookBy(truckNeeded, off) : "", gap: gaps.filter(Boolean).join("; "),
    };
  }).sort((a, b) => rank(a) - rank(b) || a.diDate.localeCompare(b.diDate));
}

export interface PreplanRow { party: string; item: string; mc: string; contract: string; inspectionDate: string; balDiQty: number; um: string; lastDi: string; diStatus: string;
  freightBasis: string; who: string; source: string }
/** Inspected but no DI yet (oracle_balance_di_ag_ic): trucks to plan ahead, tentative (guide 13). Contract found through the MC. */
export function preplan(insp: SfgRow[], mcs: SfgRow[], contracts: SfgRow[]): PreplanRow[] {
  const mc = byKey(mcs, r => `${r.VRNO}|${r.SLNO}`);
  const c = byKey(contracts, r => `${r.VRNO}|${r.ITEM_CODE}`);
  return insp.filter(r => r.ENTITY_CODE == null || r.ENTITY_CODE === "LP").map(r => {
    const contract = mc.get(`${r.MC_VRNO}|${r.MC_SLNO}`)?.CONTRACT_VRNO ?? "";
    const k = c.get(`${contract}|${r.ITEM_CODE}`);
    return {
      party: r.ACC_NAME ?? "", item: (r.ITEM_NAME ?? "").trim(), mc: r.MC_VRNO ?? "", contract, inspectionDate: isoDate(r.INSPECTION_DATE),
      balDiQty: num(r.BAL_DI_QTY), um: r.UM ?? "", lastDi: r.LAST_DI_VRNO ?? "", diStatus: r.DI_STATUS ?? "",
      freightBasis: k?.FREIGHT_BASIS ?? "", ...bookingDecision(k),
    };
  }).sort((a, b) => a.inspectionDate.localeCompare(b.inspectionDate));
}

/** Open contracts where Laser books the truck and quantity is still to bill, with the next delivery date. */
function openLaserLots(contracts: SfgRow[]) {
  return contracts.flatMap(k => {
    if (bookingDecision(k).who !== "Laser" || k.CLOSED_FLAG) return [];
    const net = num(k.NET_QTYORDER), billed = num(k.BILLED), balance = net - billed;
    if (balance <= 0.01 * net) return [];               // within 1 % is the usual cable length tolerance, not a pending lot
    const due = nextDue(k.ORDER_PLAN_SCH, billed, k.DELIVERY_TERMS);
    return due ? [{ k, due, balance: Math.round(balance * 1000) / 1000 }] : [];
  });
}

export interface DeadlineRow { contract: string; party: string; item: string; balance: number; um: string; due: string; truckNeeded: string; bookBy: string; daysLeft: number; flag: string }
/** Laser-booked contracts whose next delivery date is today or later: when the truck must be booked by. Soonest first.
 *  Contracts already past their schedule are in scheduleOverdue instead (Puja: verify those before treating them as backlog). */
export function bookingDeadlines(contracts: SfgRow[], today: string, off: Set<string>): DeadlineRow[] {
  return openLaserLots(contracts).filter(l => l.due >= today).map(({ k, due, balance }) => {
    const truckNeeded = truckNeededBy(due, off), by = bookBy(truckNeeded, off), daysLeft = daysBetween(today, by);
    return { contract: `${k.VRNO}/${k.SLNO}`, party: k.ACC_NAME ?? "", item: (k.ITEM_NAME ?? "").trim(), balance, um: k.UM ?? "",
      due, truckNeeded, bookBy: by, daysLeft, flag: daysLeft < 0 ? "OVERDUE" : daysLeft <= 3 ? "BOOK NOW" : "" };
  }).sort((a, b) => a.daysLeft - b.daysLeft);
}

export interface OverdueRow { party: string; contract: string; item: string; balance: number; um: string; due: string; daysPast: number; bucket: string; lastInvoice: string; lastDi: string }
/** "Schedule overdue - verify" (Puja, 4 Dec): Laser-booked contracts already past their schedule, by customer and age, with the last invoice
 *  and DI dates (oracle_last_3_month_sale, oracle_balance_inv_ag_di): recent dispatches mean the schedule was never updated. */
export function scheduleOverdue(contracts: SfgRow[], today: string, sales: SfgRow[], disNotInvoiced: SfgRow[]): OverdueRow[] {
  const latest = new Map<string, { inv: string; di: string }>();
  const note = (key: string, inv: string, di: string) => {
    const l = latest.get(key) ?? { inv: "", di: "" };
    latest.set(key, { inv: inv > l.inv ? inv : l.inv, di: di > l.di ? di : l.di });
  };
  for (const s of sales) note(`${s.CONTRACT_VRNO}|${s.CONTRACT_SLNO}`, parseDmy(s.SALE_BILL_DATE), isoDate(s.DI_DATE));
  for (const d of disNotInvoiced) note(`${d.CONTRACT_NO}|${d.CONTRACT_SLNO}`, "", isoDate(d.DI_DATE));
  return openLaserLots(contracts).filter(l => l.due < today).map(({ k, due, balance }) => {
    const daysPast = daysBetween(due, today), l = latest.get(`${k.VRNO}|${k.SLNO}`);
    return { party: k.ACC_NAME ?? "", contract: `${k.VRNO}/${k.SLNO}`, item: (k.ITEM_NAME ?? "").trim(), balance, um: k.UM ?? "", due, daysPast,
      bucket: daysPast < 30 ? "under 30 days" : daysPast <= 90 ? "30 to 90 days" : "over 90 days",
      lastInvoice: l?.inv || "none in 3 months", lastDi: l?.di || "none in 3 months" };
  }).sort((a, b) => a.party.localeCompare(b.party) || a.daysPast - b.daysPast);
}
