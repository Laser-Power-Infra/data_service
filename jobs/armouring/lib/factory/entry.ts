// Phase 2: checks on an entry before it is saved, and the automatic links of what was saved. Pure parts first.
import type { PrismaClient } from "../generated/prisma/client.ts";

export const SOURCES = ["intercompany", "bought", "inhouse"] as const;
export type Source = (typeof SOURCES)[number];
export const SOURCE_LABEL: Record<Source, string> = { intercompany: "Intercompany", bought: "Bought", inhouse: "In-house" };

export type ReceiptLineForm = { itemText: string; itemCode: string | null; qty: number | null; unit: string | null; weightKg: number | null; lotNo: string | null; drumCode: string | null };
export type ReceiptForm = { source: string; party: string; docNo: string; docDate: string | null; note: string | null; photoIds: number[]; lines: ReceiptLineForm[] };
export type CoilForm = { coilNo: string; heatNo: string | null; weightKg: number | null; itemText: string | null; photoIds: number[]; bobbins: { bobbinNo: string; weightKg: number | null }[] };

const t = (s: string | null | undefined, max = 200) => {
  const v = String(s ?? "").trim();
  return v ? v.slice(0, max) : null;
};
const n = (v: number | null | undefined) => (v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A clean receipt, or the reason it cannot be saved. */
export function checkReceipt(f: ReceiptForm, inhouse: boolean): { ok: true; value: ReceiptForm } | { ok: false; error: string } {
  const source = inhouse ? "inhouse" : f.source;
  if (inhouse ? source !== "inhouse" : source !== "intercompany" && source !== "bought") return { ok: false, error: "Choose where it came from." };
  const party = t(f.party);
  const docNo = t(f.docNo, 80);
  if (!party) return { ok: false, error: inhouse ? "Type the unit it came from." : "Type who sent it." };
  if (!docNo) return { ok: false, error: "Type the document number (invoice, challan or slip)." };
  const docDate = t(f.docDate, 10);
  if (docDate && (!DAY_RE.test(docDate) || Number.isNaN(Date.parse(docDate)))) return { ok: false, error: "The document date is not a date." };
  const lines = (f.lines ?? [])
    .map((l) => ({ itemText: t(l.itemText) ?? "", itemCode: t(l.itemCode, 20), qty: n(l.qty), unit: t(l.unit, 20), weightKg: n(l.weightKg), lotNo: t(l.lotNo, 80), drumCode: t(l.drumCode, 40) }))
    .filter((l) => l.itemText || l.itemCode || l.qty !== null || l.weightKg !== null || l.lotNo);
  if (!lines.length) return { ok: false, error: "Add at least one material line." };
  const bad = lines.findIndex((l) => !l.itemText);
  if (bad >= 0) return { ok: false, error: `Line ${bad + 1}: type what the material is.` };
  if (lines.some((l) => (l.qty !== null && l.qty < 0) || (l.weightKg !== null && l.weightKg < 0))) return { ok: false, error: "Quantities and weights cannot be below zero." };
  if (lines.length > 60) return { ok: false, error: "At most 60 lines in one receipt." };
  return { ok: true, value: { source, party, docNo, docDate, note: t(f.note, 500), photoIds: dedupe(f.photoIds), lines } };
}

export function checkCoil(f: CoilForm): { ok: true; value: CoilForm } | { ok: false; error: string } {
  const coilNo = t(f.coilNo, 80);
  if (!coilNo) return { ok: false, error: "Type the coil number from its tag." };
  const weightKg = n(f.weightKg);
  if (weightKg !== null && weightKg < 0) return { ok: false, error: "The coil weight cannot be below zero." };
  const bobbins = (f.bobbins ?? []).map((b) => ({ bobbinNo: t(b.bobbinNo, 40) ?? "", weightKg: n(b.weightKg) })).filter((b) => b.bobbinNo || b.weightKg !== null);
  if (bobbins.some((b) => !b.bobbinNo)) return { ok: false, error: "Every bobbin needs its number." };
  const seen = new Set<string>();
  for (const b of bobbins) {
    const k = b.bobbinNo.toUpperCase();
    if (seen.has(k)) return { ok: false, error: `Bobbin ${b.bobbinNo} is in the list twice.` };
    seen.add(k);
    if (b.weightKg !== null && b.weightKg < 0) return { ok: false, error: "Bobbin weights cannot be below zero." };
  }
  return { ok: true, value: { coilNo, heatNo: t(f.heatNo, 80), weightKg, itemText: t(f.itemText), photoIds: dedupe(f.photoIds), bobbins } };
}

const dedupe = (ids: number[]) => [...new Set((ids ?? []).filter((i) => Number.isInteger(i)))];

/** The lot of each bobbin: its latest Bobbin Log row (latest day, then off time) that names a lot. */
export async function bobbinLots(db: PrismaClient, bobbinNos: string[]): Promise<Map<string, string>> {
  if (!bobbinNos.length) return new Map();
  const rows = await db.bobbinLog.findMany({ where: { bobbinNo: { in: bobbinNos, mode: "insensitive" }, lotNo: { not: null } }, orderBy: [{ date: "desc" }, { offTime: "desc" }], select: { bobbinNo: true, lotNo: true } });
  const out = new Map<string, string>();
  for (const r of rows) if (!out.has(r.bobbinNo.toUpperCase())) out.set(r.bobbinNo.toUpperCase(), r.lotNo!);
  return out;
}

/** Looks up the lot of every bobbin that has none yet (the log may be filled after the coil was saved). */
export async function relinkBobbins(db: PrismaClient): Promise<number> {
  const open = await db.coilBobbin.findMany({ where: { lotNo: null }, select: { id: true, bobbinNo: true } });
  const lots = await bobbinLots(db, open.map((b) => b.bobbinNo));
  const found = open.filter((b) => lots.has(b.bobbinNo.toUpperCase()));
  for (const b of found) await db.coilBobbin.update({ where: { id: b.id }, data: { lotNo: lots.get(b.bobbinNo.toUpperCase())! } });
  return found.length;
}

/** Drum codes the plant knows: from the drum stock and drum needs of Cards 3 and 4. */
export async function knownDrumCodes(db: PrismaClient): Promise<Set<string>> {
  const [stock, need] = await Promise.all([
    db.cardDrumStock.findMany({ select: { drumCode: true }, distinct: ["drumCode"] }),
    db.cardDrumNeed.findMany({ where: { drumCode: { not: null } }, select: { drumCode: true }, distinct: ["drumCode"] }),
  ]);
  return new Set([...stock.map((s) => s.drumCode), ...need.map((s) => s.drumCode!)].map((c) => c.toUpperCase()));
}
