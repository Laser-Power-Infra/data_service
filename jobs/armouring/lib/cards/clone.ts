// SFG read: always the remote SFG Data API (SFG_DATA_API_URL; user, 15-Dec-26), never the old LAN clone. Where it holds a
// Card 1 source, that source is taken from it instead of the sheets, which lag behind SFG. What it lacks stays on the sheets:
// men per shift (S4), P1 orders the sheet chose, and any BOM, drum or RM item it has no row for.
// RM stock is the ERP balance (RM_STOCK), not the planner's Opening Stock (user's decision, 26-Nov-26).
import { sizeText } from "./build-drums.ts";
import type { Tables } from "./sources.ts";

type Row = Record<string, unknown>;
type Split = { qty?: unknown; pd?: unknown; done?: unknown; hod?: unknown };
export type Clone = {
  /** feed.json exported_at as "yyyy-mm-dd hh:mm IST", the form pullCheck reads. */
  pulledAt: string;
  feed: Row[];
  inputs: Row[];
  ed: { cfg: Record<string, boolean>; sums: { lk: string; part: number; qty: unknown }[] };
  splits: Record<string, Split[]>;
  bom: Row[];
  bomData: Row[];
  rmStock: Row[];
};

const slash = (base: string) => (base.endsWith("/") ? base : base + "/");

/**
 * The SFG source of a card build: always the remote SFG Data API (SFG_DATA_API_URL), never the old LAN clone (user,
 * 15-Dec-26); null = not set. Used by every sync: the scheduled job, the Connectors "Sync now" button, Regenerate on the
 * cards and npm run sync:polypark.
 */
export const readSfg = async () => (process.env.SFG_DATA_API_URL ? readSfgApi(process.env.SFG_DATA_API_URL) : null);

// SFG Data API (LAN, read-only rows of every sfg.* table at GET /<table>?limit=&offset=; GET / lists them with loaded_at).
const API_TABLES = { feed: "feed", inputs: "input_api", bom: "oracle_bom_rm_master", bomData: "load_bom_data", rmStock: "oracle_rm_stock" } as const;
const PAGE = 100_000; // the API's largest page

export async function apiTable(base: string, table: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const r = await fetch(new URL(`${table}?limit=${PAGE}&offset=${offset}`, base), { cache: "no-store", signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`SFG API ${table}: HTTP ${r.status}`);
    const page = (await r.json()) as Row[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

/** "2026-11-30T10:52:41.89+00:00" → "2026-11-30 16:22 IST". */
const istText = (iso: string) => {
  const t = new Date(new Date(iso).getTime() + 5.5 * 3_600_000).toISOString();
  return `${t.slice(0, 10)} ${t.slice(11, 16)} IST`;
};

/**
 * Reads the SFG Data API. With SFG_DATA_API_KEY set, first asks it to sync from SFG (POST /api/scheduler/sfg-sync); a failed
 * refresh is reported in the error only if the tables cannot be read either. ED production sums (GET /ed-prod/sums) and
 * split lines (GET /load-splits) are read from the API, shaped as SFG's own routes. Remote only (user, 15-Dec-26): a route
 * it cannot give fails the read, as done qty would be short without them.
 */
export async function readSfgApi(apiUrl: string, key = process.env.SFG_DATA_API_KEY): Promise<Clone> {
  const base = slash(apiUrl);
  if (key) {
    await fetch(new URL("api/scheduler/sfg-sync", base), { method: "POST", headers: { "x-api-key": key }, cache: "no-store", signal: AbortSignal.timeout(180_000) })
      .then(async (r) => (r.ok ? null : console.error(`SFG API sync: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`)))
      .catch((e) => console.error("SFG API sync:", (e as Error).message));
  }
  const route = async (path: string): Promise<Row> => {
    const r = await fetch(new URL(path, base), { cache: "no-store", signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`SFG API /${path}: HTTP ${r.status}`);
    return r.json();
  };
  const keys = Object.keys(API_TABLES) as (keyof typeof API_TABLES)[];
  const [index, ed, splits, ...tables] = await Promise.all([
    fetch(base, { cache: "no-store", signal: AbortSignal.timeout(30_000) }).then((r) => {
      if (!r.ok) throw new Error(`SFG API index: HTTP ${r.status}`);
      return r.json() as Promise<{ tables: { table_name: string; loaded_at: string }[] }>;
    }),
    route("ed-prod/sums"),
    route("load-splits"),
    ...keys.map((k) => apiTable(base, API_TABLES[k])),
  ]);
  if (!Array.isArray((ed as Clone["ed"]).sums) || typeof (splits as Row).splits !== "object") throw new Error("SFG ED sums or split lines came in an unknown shape: expected { cfg, sums } and { splits }");
  const t = Object.fromEntries(keys.map((k, i) => [k, tables[i]])) as Record<keyof typeof API_TABLES, Row[]>;
  const loaded = index.tables.find((x) => x.table_name === API_TABLES.feed)?.loaded_at;
  if (!loaded) throw new Error("SFG API lists no load time for feed");
  return { pulledAt: istText(loaded), feed: t.feed, inputs: t.inputs, ed: ed as Clone["ed"], splits: (splits as Row).splits as Clone["splits"], bom: t.bom, bomData: t.bomData, rmStock: t.rmStock };
}


const text = (v: unknown) => String(v ?? "").trim();
const num = (v: unknown) => (Number.isFinite(Number(v)) && text(v) !== "" ? Number(v) : 0);
const ticked = (v: unknown) => ["1", "true"].includes(text(v).toLowerCase());
export const lineKey = (r: Row) => `${text(r.PORD_NO)}||${text(r.MC_NO)}||${text(r.SFG_BOM)}||${text(r.SFG_CODE)}`;

/** Stage of a feed row: SFG level 3, except finished cables and the semi-finished groups (matched on 597 lines, 26-Nov-26). */
export function stageOf(l3: string, l4: string) {
  if (l3 === "CABLES") return "FINISH";
  if (l3 !== "SEMI FINISHED") return l3;
  if (l4 === "CORE INSULATED HT") return "INSULATION";
  if (l4 === "CORE TAPPED") return "TAPING";
  return l4.startsWith("LAYING") ? "LAYING" : l4;
}

/** Plant of an HOD, as SFG's _edPlant_: Kamalesh / Mukesh = Kharagpur, anyone else or nobody = Poly Park. */
const plantOf = (hod: unknown) => (/KAM+A?LESH|MUKESH/.test(text(hod).toUpperCase()) ? "KHARAGPUR" : "POLY PARK");

/**
 * Production done of a feed line, as SFG's getLineProdDone: manual done (split parts, the HOD's pending = 0, the Done tick,
 * or the entered qty) plus the Entry Dashboard (JC_PROD) qty when the line's HOD is at a plant where that is switched on.
 */
export function doneOf(r: Row, c: Pick<Clone, "inputs" | "ed" | "splits">, inputs = new Map(c.inputs.map((x) => [text(x.line_id), x]))) {
  const k = lineKey(r);
  const on = (hod: unknown) => text(hod) !== "" && !!c.ed.cfg[plantOf(hod)];
  const ed = c.ed.sums.filter((s) => s.lk === k);
  const edPart = (p: number) => ed.filter((s) => s.part === p).reduce((a, s) => a + num(s.qty), 0);
  const parts = c.splits[k] ?? [];
  if (parts.length)
    return parts.reduce((a, s, i) => a + (ticked(s.done) ? num(s.qty) : num(s.pd)) + (on(s.hod) ? edPart(i + 1) + (i === 0 ? edPart(0) : 0) : 0), 0);
  const rec = inputs.get(k) ?? {};
  const pend = r["SFG_REQUIRED_AG_BAL TO PRD FG"];
  const net = num(r.SFG_NET_ORD_QTY);
  const base = text(pend) !== "" && num(pend) === 0 ? net : ticked(rec.done) ? net : num(rec.prod_done);
  return base + (on(rec.hod) ? ed.reduce((a, s) => a + num(s.qty), 0) : 0);
}

/**
 * Card 1 sources with the clone laid over the sheets. Orders: every P7 order with a line still open (> 0.05), every
 * order Club & Run lists (`clubOrders`, so the P1 HT core orders of an approved lot come too – guide v4, 1.1), and the
 * other orders the sheet holds, refreshed from the clone while still open. An order the clone does not hold keeps its sheet lines.
 */
export function withClone(sheet: Tables, c: Clone, clubOrders: Set<string> = new Set()): Tables {
  const inputs = new Map(c.inputs.map((x) => [text(x.line_id), x]));
  const byOrder = Map.groupBy(c.feed.filter((r) => text(r.PORD_NO)), (r) => text(r.PORD_NO));
  const sheetOrders = new Set(sheet.lines.map((l) => l.prodOrder));
  const lines: Tables["lines"] = [];
  const sfgOrders: Tables["sfgOrders"] = [];
  for (const [o, rows] of byOrder) {
    if (!o.startsWith("P7") && !sheetOrders.has(o) && !clubOrders.has(o)) continue;
    const ls = new Map(
      rows.map((r) => {
        const netQty = num(r.SFG_NET_ORD_QTY), doneQty = doneOf(r, c, inputs);
        const l = {
          prodOrder: o, fgType: text(r.FG_LEVEL_4_NAME) || null, stage: stageOf(text(r.SFG_LEVEL_3_NAME), text(r.SFG_LEVEL_4_NAME)), sfgCode: text(r.SFG_CODE), sfgItem: text(r.SFG_NAME),
          netQty, doneQty, balance: netQty - doneQty, scope: o.startsWith("P7") ? "Kharagpur" : o.startsWith("P1") ? "Core for Poly Park (P1)" : null,
          sfgBom: text(r.SFG_BOM) || null, fgItemCode: text(r.FGITEMCODE) || text(r.FG_ITEM_CODE) || null, contractNo: text(r.CONTRACT_VRNO) || text(r.CONT_VRNO) || null,
          sfgLevel4: text(r.SFG_LEVEL_4_NAME) || null,
        };
        return [`${l.stage}|${l.sfgCode}`, l] as const; // the feed repeats a few lines; one per key, as the sheet sync
      }),
    );
    if (![...ls.values()].some((l) => l.balance > 0.05)) continue;
    lines.push(...ls.values());
    const r = rows[0];
    const d = /^\d{4}-\d{2}-\d{2}/.exec(text(r.PORD_DATE));
    sfgOrders.push({ prodOrder: o, mcNo: text(r.MC_NO) || null, orderDate: d ? new Date(`${d[0]}T00:00:00Z`) : null, party: text(r.ACC_NAME).slice(0, 28) || null, fgItem: text(r.FG_ITEM_NAME) || null, approved: text(r.APPROVE_STATUS) === "APPROVED" ? "Yes" : "No", fgNet: num(r.FG_NET_ORDERQTY), fgDone: num(r.FG_PRODUCTION_QTY) });
  }
  // Sheet orders the clone does not hold at all: kept as the sheet has them.
  const kept = sheet.lines.filter((l) => !byOrder.has(l.prodOrder));
  lines.push(...kept);
  sfgOrders.push(...sheet.sfgOrders.filter((o) => !byOrder.has(o.prodOrder)));

  const boms = new Set(lines.flatMap((l) => (l.sfgBom ? [l.sfgBom] : [])));
  const bom = c.bom
    .filter((r) => boms.has(text(r.BOM_ID)))
    .map((r) => ({ sfgBom: text(r.BOM_ID), lineNo: num(r.SLNO), materialCode: text(r.BOM_ITEM_CODE), material: text(r.RM_NAME), kgPerKm: num(r.QTYUNIT) }));
  const inClone = new Set(bom.map((b) => b.sfgBom));
  bom.push(...sheet.bom.filter((b) => boms.has(b.sfgBom) && !inClone.has(b.sfgBom)));

  // Drum: contract + FG item in BOM Data (= the RM REQUIREMENT sheet on all 105 orders of 24-Nov-26); else the sheet's.
  const drumOf = new Map(c.bomData.filter((r) => text(r.drum_code) && num(r.packing_leanth) > 0).map((r) => [`${text(r.contract_no)}|${text(r.item_code)}`, r]));
  const sheetDrum = new Map(sheet.drums.map((d) => [d.prodOrder, d]));
  const drums = [...new Map(lines.filter((l) => l.contractNo && l.fgItemCode).map((l) => [l.prodOrder, l]))].flatMap(([prodOrder, l]) => {
    const r = drumOf.get(`${l.contractNo}|${l.fgItemCode}`);
    if (r) return [{ prodOrder, contractNo: l.contractNo!, drumCode: text(r.drum_code), drumSize: sizeText(text(r.drum_name)), drumKm: num(r.packing_leanth) / 1000 }];
    const s = sheetDrum.get(prodOrder);
    return s ? [s] : [];
  });

  // RM stock: the clone's ERP balance alone, never mixed with a sheet (27-Nov-26).
  const rm = c.rmStock.map((r) => ({ itemCode: text(r.ITEM_CODE), item: text(r.ITEM_NAME), qtyForPlanning: num(r.BALANCE_STOCK) }));

  return { ...sheet, lines, sfgOrders, bom, drums, rm, via: "SFG clone" };
}
