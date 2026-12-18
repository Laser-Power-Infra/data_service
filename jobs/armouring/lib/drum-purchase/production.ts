// Production entry of every drum made (Puja 12-Dec-26). Each wooden drum assembled takes its flanges (2 per drum in the
// drum BOM) out of the store with a PROD issue, and the drum itself comes into stock with a PROD receipt (ERP
// STK_MOVEMENT_FY). So per plant, flange and day: drums entered should be flanges issued ÷ flanges per drum. A
// shortfall is drums assembled without a production entry; an excess is drums entered without their flanges issued.
// Matched by flange, never by drum (guide 4.3): drums of one flange are added up. Read only on ERP; pure except sync.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { apiTable } from "../cards/clone.ts";
import { drumFlange, flangeKey, matchFlange, parseFlange } from "./flange.ts";
import { plantOfGodown } from "./erp-stock.ts";
import type { DpPlant } from "./settings.ts";

/** ERP STK_MOVEMENT_FY (one row per day, godown, item and transaction nature). */
export const STK_MOVEMENT = "oracle_817039f9";

export type Movement = { plant: DpPlant; day: string; code: string; name: string; kind: "drum" | "flange"; made: number; issued: number };

/** Wooden drums are MD01… (MD02… are steel drums: no wooden flange). */
const isWoodenDrum = (code: string) => /^MD01/.test(code);

/** STK_MOVEMENT_FY rows → drum receipts and flange issues in production, per plant, day and item. */
export function drumMovements(rows: Record<string, unknown>[]): Movement[] {
  const out = new Map<string, Movement>();
  for (const r of rows) {
    if (String(r.TNATURE ?? "").trim() !== "PROD") continue;
    const code = String(r.ITEM_CODE ?? "").trim();
    const name = String(r.ITEM_NAME ?? "").trim();
    const kind = isWoodenDrum(code) ? "drum" : parseFlange(name) ? "flange" : null;
    if (!kind) continue;
    const made = kind === "drum" ? Number(r.RECD ?? 0) || 0 : 0;
    const issued = kind === "flange" ? Number(r.ISSUED ?? 0) || 0 : 0;
    if (!made && !issued) continue;
    const plant = plantOfGodown("", String(r.GODOWN_NAME ?? ""));
    const day = String(r.TXN_DAY ?? "").slice(0, 10);
    const k = `${plant}|${day}|${code}`;
    const was = out.get(k);
    if (was) {
      was.made += made;
      was.issued += issued;
    } else out.set(k, { plant, day, code, name, kind, made, issued });
  }
  return [...out.values()];
}

type FlangeItem = { code: string; name: string; flangeKey: string | null; dia: number | null; thick: number | null; c: number | null; seg: number };
type BomLine = { drumCode: string; itemCode: string; qtyPerDrum: number };

/** The flange of a drum code and how many per drum: the drum BOM first, else the drum's size when it names one flange. */
export function flangeOfDrum(code: string, name: string, bom: BomLine[], flanges: FlangeItem[]): { flange: string; perDrum: number } | null {
  const codes = new Set(flanges.map((f) => f.code));
  const b = bom.find((l) => l.drumCode === code && codes.has(l.itemCode));
  if (b) return { flange: b.itemCode, perDrum: b.qtyPerDrum || 2 };
  const f = drumFlange(name);
  // LOMBU flanges never for ordinary drums; a LOMBU drum takes a LOMBU flange when one fits, else the ordinary one.
  const isL = (x: { name: string }) => /LOMBU|LAMBU/i.test(x.name);
  const plain = flanges.filter((x) => !isL(x));
  const hit = !f ? null : isL({ name }) ? (matchFlange(f, flanges.filter(isL)) ?? matchFlange(f, plain)) : matchFlange(f, plain);
  return hit ? { flange: hit, perDrum: 2 } : null;
}

/** Flange items from the movement names, for flanges issued that are not in the item master yet. */
export function flangesOf(moves: Movement[], known: FlangeItem[]): FlangeItem[] {
  const out = new Map(known.map((f) => [f.code, f]));
  for (const m of moves) {
    if (m.kind !== "flange" || out.has(m.code)) continue;
    const f = parseFlange(m.name);
    if (f) out.set(m.code, { code: m.code, name: m.name, flangeKey: `${flangeKey(f)}${/LOMBU|LAMBU/i.test(m.name) ? " (LOMBU)" : ""}`, dia: f.dia, thick: f.thick, c: f.c, seg: f.seg });
  }
  return [...out.values()];
}

export type CheckStatus = "Matched" | "Production entry missing" | "Flanges not issued" | "Entered at the other plant";
export type CheckRow = {
  plant: DpPlant; day: string; month: string; flange: string; flangeName: string; drums: number; drumCodes: string;
  flangesIssued: number; perDrum: number; byFlanges: number; withoutEntry: number; status: CheckStatus;
};
export type Unmapped = { plant: DpPlant; code: string; name: string; drums: number; first: string; last: string; suggested: string | null; suggestedName: string | null; explained: number };

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Per plant, flange and day: drums entered vs flanges issued ÷ flanges per drum. "Entered at the other plant" when the
 * two plants' differences cancel on that day (drum entered in one plant's godown, flanges issued from the other's).
 * A drum the BOM gives no flange for stays in `unmapped` (wrong BOM, Sambhu to confirm); when the flanges issued on
 * the days it was made point to one flange (at least 80 % of its drums explained), it is counted on that flange.
 */
export function productionCheck(moves: Movement[], bom: BomLine[], known: FlangeItem[]): { rows: CheckRow[]; unmapped: Unmapped[] } {
  const flanges = flangesOf(moves, known);
  const fname = new Map(flanges.map((f) => [f.code, f.flangeKey ?? f.name]));
  type Cell = { plant: DpPlant; day: string; flange: string; drums: number; codes: Set<string>; issued: number; perDrum: number };
  const cell = new Map<string, Cell>();
  const at = (plant: DpPlant, day: string, flange: string, perDrum = bom.find((l) => l.itemCode === flange)?.qtyPerDrum || 2) => {
    const k = `${plant}|${day}|${flange}`;
    let c = cell.get(k);
    if (!c) cell.set(k, (c = { plant, day, flange, drums: 0, codes: new Set(), issued: 0, perDrum }));
    return c;
  };
  const loose = new Map<string, { u: Unmapped; days: Map<string, number> }>();
  for (const m of moves) {
    if (m.kind === "flange") {
      at(m.plant, m.day, m.code).issued += m.issued;
      continue;
    }
    const f = flangeOfDrum(m.code, m.name, bom, flanges);
    if (f) {
      const c = at(m.plant, m.day, f.flange, f.perDrum);
      c.drums += m.made;
      c.codes.add(m.code);
      continue;
    }
    const k = `${m.plant}|${m.code}`;
    const w = loose.get(k) ?? { u: { plant: m.plant, code: m.code, name: m.name, drums: 0, first: m.day, last: m.day, suggested: null, suggestedName: null, explained: 0 }, days: new Map() };
    w.u.drums += m.made;
    if (m.day < w.u.first) w.u.first = m.day;
    if (m.day > w.u.last) w.u.last = m.day;
    w.days.set(m.day, (w.days.get(m.day) ?? 0) + m.made);
    loose.set(k, w);
  }
  const gap = (c: { drums: number; issued: number; perDrum: number }) => c.issued / c.perDrum - c.drums;
  // Drums with no flange in the BOM: the flange whose unexplained issues on those days cover them; biggest first.
  for (const { u, days } of [...loose.values()].sort((a, b) => b.u.drums - a.u.drums)) {
    let best: { flange: string; explained: number } | null = null;
    for (const fl of new Set([...cell.values()].filter((c) => c.plant === u.plant && days.has(c.day) && gap(c) > 0).map((c) => c.flange))) {
      let explained = 0;
      for (const [day, made] of days) {
        const c = cell.get(`${u.plant}|${day}|${fl}`);
        if (c) explained += Math.min(made, Math.max(0, gap(c)));
      }
      if (!best || explained > best.explained) best = { flange: fl, explained };
    }
    if (best && best.explained >= 0.8 * u.drums) {
      u.suggested = best.flange;
      u.suggestedName = fname.get(best.flange) ?? best.flange;
      u.explained = round(best.explained);
      for (const [day, made] of days) {
        const c = at(u.plant, day, best.flange);
        c.drums += made;
        c.codes.add(`${u.code} (wrong BOM)`);
      }
    }
  }
  const rows = [...cell.values()].map((c): CheckRow => {
    const g = round(gap(c));
    const other = cell.get(`${c.plant === "kgp" ? "dhulagori" : "kgp"}|${c.day}|${c.flange}`);
    const status: CheckStatus = Math.abs(g) < 0.5 ? "Matched" : other && Math.abs(g + gap(other)) < 0.5 ? "Entered at the other plant" : g > 0 ? "Production entry missing" : "Flanges not issued";
    return {
      plant: c.plant, day: c.day, month: c.day.slice(0, 7), flange: c.flange, flangeName: fname.get(c.flange) ?? c.flange, drums: round(c.drums), drumCodes: [...c.codes].sort().join(", "),
      flangesIssued: round(c.issued), perDrum: c.perDrum, byFlanges: round(c.issued / c.perDrum), withoutEntry: g, status,
    };
  });
  rows.sort((a, b) => b.day.localeCompare(a.day) || a.flangeName.localeCompare(b.flangeName));
  return { rows, unmapped: [...loose.values()].map((w) => ({ ...w.u, drums: round(w.u.drums) })).sort((a, b) => b.drums - a.drums) };
}

/** Reads STK_MOVEMENT_FY and replaces the drum production movements. */
export async function syncDrumProduction(db: Pick<PrismaClient, "dpProduction" | "$transaction">, base: string, now = new Date()) {
  const moves = drumMovements(await apiTable(base, STK_MOVEMENT));
  await db.$transaction(
    async (tx) => {
      await tx.dpProduction.deleteMany({});
      await tx.dpProduction.createMany({ data: moves.map((m) => ({ plant: m.plant, day: new Date(`${m.day}T00:00:00Z`), itemCode: m.code, itemName: m.name, kind: m.kind, made: m.made, issued: m.issued, asOf: now })) });
    },
    { timeout: 120_000, maxWait: 20_000 },
  );
  return { movements: moves.length, drumsMade: Math.round(moves.reduce((a, m) => a + m.made, 0)), flangesIssued: Math.round(moves.reduce((a, m) => a + m.issued, 0)) };
}

/** The check from the stored movements, for one plant. */
export async function loadProductionCheck(plant: DpPlant) {
  const { dbFor } = await import("../db.ts");
  const db = dbFor("kgp");
  const [prod, bom, flanges] = await Promise.all([db.dpProduction.findMany(), db.dpDrumBom.findMany(), db.dpItem.findMany({ where: { kind: "flange" } })]);
  const moves: Movement[] = prod.map((p) => ({ plant: p.plant as DpPlant, day: p.day.toISOString().slice(0, 10), code: p.itemCode, name: p.itemName, kind: p.kind as Movement["kind"], made: p.made, issued: p.issued }));
  const all = productionCheck(moves, bom, flanges);
  return { rows: all.rows.filter((r) => r.plant === plant), unmapped: all.unmapped.filter((u) => u.plant === plant), asOf: prod[0]?.asOf.toISOString() ?? null };
}
