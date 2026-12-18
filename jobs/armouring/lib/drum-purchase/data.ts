// Drum purchase: reads for the board and the tables (guide 6.2 screens 1–2, phase 2). The need comes from the plant's
// latest card issue (card_drum_need: drums still to assemble, with their ready-by date), mapped to flanges through the
// drum BOM; stock is the ERP snapshot of both plants; supply is the open requisition balance. Server only.
import { dbFor } from "../db.ts";
import { plantToday } from "../club/load.ts";
import { drumFlange, matchFlange, parseFlange } from "./flange.ts";
import { netFlanges, planBacked, type BoardRow, type FlangeIn, type NeedLine, type OpenReq } from "./netting.ts";
import { DP_PLANTS, DP_SETTINGS, PLANT_NAME, withDefaults, type DpPlant, type DpSettings } from "./settings.ts";

type ItemLite = { code: string; name: string; kind: string; dia: number | null; thick: number | null; c: number | null; seg: number };
const norm = (s: string) => s.toUpperCase().replace(/["'`]/g, "").replace(/\s+/g, "");

/** The item a requisition's text names: a flange by diameter × thickness × C, anything else by its exact name; null if unclear. */
export function matchItem(text: string, items: ItemLite[]): string | null {
  const f = parseFlange(text);
  if (f) return matchFlange(f, items.filter((i) => i.kind === "flange"));
  const n = norm(text);
  return items.find((i) => norm(i.name) === n)?.code ?? null;
}

/** A drum the BOM gives no flange for (Puja 12-Dec-26): marked as a wrong BOM, for Sambhu to confirm. */
export const BOM_CONFIRMS = "Sambhu (sambhu@laserpowerinfra.com)";
export const WRONG_BOM = `Wrong BOM – ${BOM_CONFIRMS} to confirm`;

const db = () => dbFor("kgp"); // drum purchase tables: main schema, plant column

export async function dpSettings(): Promise<DpSettings> {
  return withDefaults((await db().setting.findUnique({ where: { key: DP_SETTINGS } }))?.value);
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** Drums still to make on each plant's latest card, as flange need; drums whose flange is not known are returned apart. */
async function cardNeed(items: ItemLite[], bom: { drumCode: string; itemCode: string; qtyPerDrum: number }[]) {
  const flangeOf = new Map<string, { code: string; per: number }>();
  const kind = new Map(items.map((i) => [i.code, i.kind]));
  for (const b of bom) if (kind.get(b.itemCode) === "flange") flangeOf.set(b.drumCode, { code: b.itemCode, per: b.qtyPerDrum });
  const lines: NeedLine[] = [];
  const missing: { plant: DpPlant; drumCode: string | null; drumSize: string; drums: number; readyBy: string; orders: string; who: string }[] = [];
  const issues: Record<DpPlant, string | null> = { kgp: null, dhulagori: null };
  const sheet = new Map<string, { kgp: number | null; dhulagori: number | null }>();
  for (const plant of DP_PLANTS) {
    const p = dbFor(plant);
    const issue = await p.cardIssue.findFirst({ where: { drumNeed: { some: {} } }, orderBy: { id: "desc" }, select: { id: true, version: true } }).catch(() => null);
    if (!issue) continue;
    issues[plant] = issue.version;
    const [need, stock] = await Promise.all([p.cardDrumNeed.findMany({ where: { issueId: issue.id, toAssemble: { gt: 0 } } }), p.cardDrumStock.findMany({ where: { issueId: issue.id } })]);
    for (const n of need) {
      const f = (n.drumCode && flangeOf.get(n.drumCode)) || (() => {
        const df = drumFlange(n.drumSize);
        const code = df ? matchFlange(df, items.filter((i) => i.kind === "flange")) : null;
        return code ? { code, per: 2 } : null;
      })();
      if (!f) {
        missing.push({ plant, drumCode: n.drumCode, drumSize: n.drumSize, drums: n.toAssemble, readyBy: day(n.readyBy)!, orders: n.prodOrder, who: /STEEL/i.test(n.drumSize) ? "Steel drum: no wooden flange (steel drums are not in this phase)" : `${WRONG_BOM}${n.drumCode ? "" : " (no drum code on the order)"}` });
        continue;
      }
      lines.push({ plant, flange: f.code, drums: n.toAssemble, perDrum: f.per, readyBy: day(n.readyBy), window: "card", ref: n.prodOrder });
    }
    // The Drum Stock sheet's flange figures (as the card read them), for checking against ERP: per flange, the largest.
    if (plant === "kgp")
      for (const s of stock) {
        const f = flangeOf.get(s.drumCode);
        if (!f) continue;
        const was = sheet.get(f.code) ?? { kgp: null, dhulagori: null };
        sheet.set(f.code, { kgp: Math.max(was.kgp ?? -1, s.flangesKgp ?? -1) < 0 ? null : Math.max(was.kgp ?? 0, s.flangesKgp ?? 0), dhulagori: Math.max(was.dhulagori ?? -1, s.flangesPp ?? -1) < 0 ? null : Math.max(was.dhulagori ?? 0, s.flangesPp ?? 0) });
      }
  }
  return { lines, missing, issues, sheet };
}

export type Board = {
  plant: DpPlant; rows: (BoardRow & { sheetStock: number | null; awaiting: number; awaitingNos: number[] })[]; missing: Awaited<ReturnType<typeof cardNeed>>["missing"];
  issue: string | null; stockAsOf: string | null; settings: DpSettings; backed: Map<number, boolean>;
};

/** The requirement board of one plant (flanges), with plan-backed / extra for every open requisition of both plants. */
export async function loadBoard(plant: DpPlant, today = plantToday()): Promise<Board> {
  const d = db();
  const [settings, items, bom, stock, reqs, rules] = await Promise.all([
    dpSettings(),
    d.dpItem.findMany(),
    d.dpDrumBom.findMany(),
    d.dpStock.findMany({ where: { source: "erp" } }),
    d.dpRequisition.findMany({ where: { OR: [{ status: null }, { status: "PENDING" }], NOT: { approval: "CANCELLED" }, itemCode: { not: null } } }),
    d.dpVendorRule.findMany({ where: { active: true, leadDays: { not: null } }, orderBy: { priority: "asc" } }),
  ]);
  const need = await cardNeed(items, bom);
  const haveStock = stock.length > 0;
  const qty = new Map(stock.map((s) => [`${s.plant}|${s.itemCode}`, s.qty]));
  const flanges: FlangeIn[] = items.filter((i) => i.kind === "flange").map((i) => ({ code: i.code, name: i.name, stock: { kgp: haveStock ? (qty.get(`kgp|${i.code}`) ?? 0) : null, dhulagori: haveStock ? (qty.get(`dhulagori|${i.code}`) ?? 0) : null } }));
  // System indents awaiting approval are proposals, not supply: the board leaves them out and shows them apart.
  const proposal = (r: (typeof reqs)[number]) => r.source === "auto" && r.approval === null;
  const awaiting = new Map<string, { qty: number; reqNos: number[] }>();
  for (const r of reqs.filter((r) => proposal(r) && r.plant === plant)) {
    const a = awaiting.get(r.itemCode!) ?? { qty: 0, reqNos: [] };
    a.qty += r.qty;
    a.reqNos.push(r.reqNo);
    awaiting.set(r.itemCode!, a);
  }
  const open: OpenReq[] = reqs.filter((r) => !proposal(r)).map((r) => ({ reqNo: r.reqNo, plant: r.plant as DpPlant, flange: r.itemCode!, balance: r.qty - r.delivered }));
  const rule = (code: string) => {
    const r = rules.find((x) => x.plant === plant && (x.itemGroup === code || x.itemGroup === "flange"));
    return r ? { leadDays: r.leadDays, perQty: r.perQty } : null;
  };
  const all = DP_PLANTS.map((p) => netFlanges(p, flanges, need.lines, open, { today, settings, rule }));
  const toBuy = new Map(all.flatMap((rows, i) => rows.map((r) => [`${DP_PLANTS[i]}|${r.code}`, r.toBuy] as const)));
  const rows = all[DP_PLANTS.indexOf(plant)].map((r) => ({ ...r, sheetStock: need.sheet.get(r.code)?.[plant] ?? null, awaiting: awaiting.get(r.code)?.qty ?? 0, awaitingNos: awaiting.get(r.code)?.reqNos ?? [] }));
  const asOf = stock.reduce<Date | null>((m, s) => (!m || s.asOf > m ? s.asOf : m), null);
  // One line per drum and order: drums added up, earliest ready-by.
  const missing = [...Map.groupBy(need.missing.filter((m) => m.plant === plant), (m) => `${m.drumCode ?? m.drumSize}|${m.orders}`).values()].map((ms) => ({ ...ms[0], drums: ms.reduce((a, m) => a + m.drums, 0), readyBy: ms.map((m) => m.readyBy).sort()[0] }));
  return { plant, rows, missing, issue: need.issues[plant], stockAsOf: asOf ? asOf.toISOString() : null, settings, backed: planBacked(open, toBuy) };
}

/** Requisitions of a plant for the table, newest first, with balance and plan-backed / extra for the open ones. */
export async function requisitionRows(plant: DpPlant) {
  const [reqs, board] = await Promise.all([db().dpRequisition.findMany({ where: { plant }, orderBy: { reqNo: "desc" } }), loadBoard(plant)]);
  return reqs.map((r) => {
    const open = r.status !== "CLOSED" && r.approval !== "CANCELLED";
    const backed = board.backed.get(r.reqNo);
    return {
      reqNo: r.reqNo, date: day(r.date), requester: r.requester, item: r.itemText, itemCode: r.itemCode ?? "not matched", mcNo: r.mcNo, qty: r.qty, delivered: r.delivered, balance: Math.round((r.qty - r.delivered) * 1000) / 1000,
      status: r.status ?? "(blank)", approval: r.approval ?? "Not approved", approvedBy: r.approvedBy, check: !open ? "–" : r.source === "auto" ? "Plan (system indent)" : backed === undefined ? (r.itemCode ? "No card need" : "Item not matched") : backed ? "Plan-backed" : "Extra", reason: r.reason, note: r.importNote, source: r.source, remarks: r.remarks,
    };
  });
}

export const plantLabel = (p: DpPlant) => PLANT_NAME[p];
