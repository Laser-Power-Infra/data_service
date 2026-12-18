// Live data → the Card No. 3 planner input (PLANNER_LOGIC.md section 0), and the card plan in the shape load.ts stores.
//   Balance per order, stage and conductor size = max(0, SFG net quantity − done); conductor / insulation below
//   0.1 core km = 0, laying / inner / armouring / outer below 0.06 km = 0. Lot and run order (decimal) from Club & Run.
//   Machines of each order: the Card No. 3 route table (prisma/data/kgp_card3_routes.json, seeded from data.py /
//   routes.csv); an order not in it gets the default route by size and is listed to confirm.
import type { Rules } from "../rules.ts";
import type { Tables } from "../sources.ts";
import type { Day } from "../sheet.ts";
import { addDays } from "../calendar.ts";
import { ORDER_STAGES } from "../../club/club.ts";
import { ppcOrders, type Card1Plan, type Halt, type NotPlanned, type NotPlanned5 } from "../plan.ts";
import type { AcsrOrder, HtOrder, LtOrder, LtPart, No3Input, No3Md } from "./input.ts";
import { planNo3 } from "./plan.ts";
import { cardRows, type No3Labels } from "./rows.ts";
import { dt9Ok, shapeOf } from "./ms11.ts";
import { no3Checks, type No3Checks } from "./checks.ts";
import routesJson from "../../../prisma/data/kgp_card3_routes.json" with { type: "json" };

type LtRoute = Partial<Pick<LtOrder, "cond" | "pcond" | "insm" | "lay" | "sh" | "arm" | "ins" | "big" | "taped" | "abc">> & { types?: Record<string, string>; oc?: boolean; note?: string; /** Last stage made at Kharagpur; later stages go to Poly Park (0 here). */ kgpUpto?: "INNER" };
export type Card3Routes = { source: string; md: No3Md; htSeq: string[]; ht: Record<string, { kv: number }>; acsr: string[]; lt: Record<string, LtRoute>; notPlanned?: Record<string, string> };
export const CARD3_ROUTES = routesJson as unknown as Card3Routes;

const COND_CUT = 0.1;
const CABLE_CUT = 0.06;
type Line = Tables["lines"][number];
const maxSizeOf = (sizes: number[]) => Math.max(0, ...sizes);
const sizeOf = (s: string) => Number(/\d+(\.\d+)?/.exec(s)?.[0] ?? NaN);
/** The order number as plan.py writes it: P726Y-00294 → "294". */
export const shortNo = (po: string) => String(Number(po.split("-")[1] ?? po));

/** ERP material name → the short name of Card No. 3 (data.py), so the planner's compound rules read it the same. */
export function shortMat(name: string): string {
  const n = name.trim();
  const u = n.toUpperCase();
  const dim = (s: string) => s.replace(/\s*[*xX×]\s*/, "×");
  let m: RegExpExecArray | null;
  if (/^ALUMINI?UM WIRE ROD$/i.test(n)) return "Aluminium Wire Rod";
  if ((m = /^ALLOY WIRE ROD.*6201\)?\s*(\(CG\))?/i.exec(n))) return `Alloy wire rod 6201${m[1] ? " (CG)" : ""}`;
  if (/^LT XLPE/i.test(n)) return "LT XLPE (SFG)";
  if (/LT CATALYST.*SC-?1/i.test(n)) return "LT catalyst SC-1";
  if (/^HT XLPE SIOPLAS/i.test(n)) return "HT XLPE Sioplas (SFG)";
  if (/^SEMICON SIOPLAS/i.test(n)) return "Semicon Sioplas (SFG)";
  if (/^XLPE COMPOUND CCV/i.test(n)) return "XLPE compound CCV";
  if (/^SEMI ?CON\s*-?\s*CCV/i.test(n)) return "Semicon CCV";
  if (/^HDPE COMPOUND/i.test(n)) return "HDPE compound (Quad)";
  if ((m = /^RP PVC BLACK\s*([\d.]+)/i.exec(n))) return `RP PVC black ${m[1]}`;
  if ((m = /^PVC COMPOUND\s*([\d.]+)$/i.exec(n))) return `PVC compound ${m[1]}`;
  if (/^PVC FILLER/i.test(n)) return "PVC filler";
  if (/^PP FILLER/i.test(n)) return "PP filler";
  if ((m = /^STEEL STRIP\s*([\d.]+\s*[*xX×]\s*[\d.]+)\s*MM\s*(\((?:IS|N)\))?/i.exec(n))) return `Steel strip ${dim(m[1])}${m[2] ? ` ${m[2].toUpperCase()}` : ""}`;
  if ((m = /^STEEL WIRE\s*([\d.]+)\s*MM\s*(\((?:IS|N)\))?/i.exec(n))) return `Steel wire ${m[1]}${m[2] ? ` ${m[2].toUpperCase()}` : ""}`;
  if ((m = /^NON CONDUCTIVE WATER SWELLABLE TAPE\s*([\d.]+\s*[*xX×]\s*[\d.]+)/i.exec(n))) return `NC WS tape ${dim(m[1])}`;
  if ((m = /^SEMI CONDUCTIVE WATER SWELLABLE TAPE\s*([\d.]+\s*[*xX×]\s*[\d.]+)/i.exec(n))) return `SC WS tape ${dim(m[1])}`;
  if ((m = /^WATER SWELLABLE TAPE\s*([\d.]+\s*[*xX×]\s*[\d.]+)/i.exec(n))) return `WS tape ${dim(m[1])}`;
  if ((m = /^POLYE?STER TAPE\s*([\d.]+)\s*MM\s*[*xX×]\s*([\d.]+)/i.exec(n))) return `Polyester tape ${m[1]}×${m[2]}`;
  if ((m = /^RUBBERI[SZ]ED COTTON TAPE\s*\(?([\d.]+\s*[*xX×]\s*[\d.]+)/i.exec(n))) return `Rubberized cotton tape ${dim(m[1])}`;
  return u === n ? n.charAt(0) + n.slice(1).toLowerCase() : n;
}

export type Card3Plan = Omit<Card1Plan, "rows"> & { rows: (Card1Plan["rows"][number] & No3Labels)[]; checks: No3Checks; input: No3Input };

/** The Card No. 3 plan from live data: which orders are planned (same rules as Card 1, 4.1), the input, the plan. */
export function planCard3(t: Tables, d0: Day, r: Rules, sfgAsOf: string, routes: Card3Routes = CARD3_ROUTES): Card3Plan {
  const ppc = ppcOrders(t);
  const unapproved = new Set(t.sfgOrders.filter((o) => !/^yes$/i.test(o.approved ?? "")).map((o) => o.prodOrder));
  const linesBy = Map.groupBy(t.lines, (l) => l.prodOrder);
  const bomBy = Map.groupBy(t.bom, (b) => b.sfgBom);
  const lotBy = new Map(t.lots.map((l) => [l.lotNo, l]));
  const machineOf = new Map(r.machines.map((m) => [m.machine, m]));
  const group = (m: string) => machineOf.get(m)?.group ?? m;
  const decision = new Map(r.orderDecisions.map((d) => [d.order, d]));
  const drumOf = new Map(t.drums.map((d) => [d.prodOrder, d]));
  const partyOf = (p: string | null) => (p ? (r.partyShort[p.trim()] ?? p.trim().split(/\s+/)[0]) : "–");
  const toConfirm: string[] = [];
  const confirm = (s: string) => void (toConfirm.includes(s) || toConfirm.push(s));
  const notPlanned: NotPlanned[] = [];
  const notPlanned5: NotPlanned5[] = [];
  const bomMissing: Card1Plan["bomMissing"] = [];
  const drumMissing: Card1Plan["drumMissing"] = [];
  const doubtful: Card1Plan["doubtful"] = [];

  const approved = (lotNo: string | null) => {
    const l = lotNo ? lotBy.get(lotNo) : undefined;
    return !!l && l.approvedByMd && l.sentToPlant !== false;
  };
  const clubOrders = t.orders.filter((o) => approved(o.lotNo));
  const lt: LtOrder[] = [];
  const ht: HtOrder[] = [];
  const acsr: AcsrOrder[] = [];
  const bomUsed = new Set<string>();

  for (const o of clubOrders) {
    const lines = linesBy.get(o.prodOrder) ?? [];
    const party = partyOf(o.party);
    const cableShort = [o.cores && o.sizeSqmm ? `${o.cores}C×${o.sizeSqmm}` : "", o.insulation ?? ""].filter(Boolean).join(" ");
    const orderText = `${party} ${o.prodOrder} (${[o.lotNo, cableShort].filter(Boolean).join(", ")})`;
    const np5 = (kind: NotPlanned5["kind"], extra: Partial<NotPlanned5> = {}) => notPlanned5.push({ customer: party, prodOrder: o.prodOrder, lot: o.lotNo ?? "–", cable: cableShort, kind, ...extra });
    const mdc = new Set(o.mdComplete ?? []);
    const net = (l?: Line) => (l && !mdc.has(l.stage) ? Math.max(0, l.netQty - l.doneQty) : 0);
    const condBal = (l?: Line) => (net(l) < COND_CUT ? 0 : net(l));
    const cableBal = (l?: Line) => (net(l) < CABLE_CUT ? 0 : net(l));
    const isHt = o.prodOrder.startsWith("P1") || o.prodOrder in routes.ht;
    // HT: Kharagpur makes the conductor and the insulated core only; laying onwards is Poly Park's.
    const open = isHt
      ? lines.some((l) => ["CONDUCTOR", "INSULATION"].includes(l.stage) && condBal(l) > 0)
      : lines.some((l) => (["CONDUCTOR", "INSULATION"].includes(l.stage) ? condBal(l) : cableBal(l)) > 0);
    if (mdc.size) {
      const whole = !lines.some((l) => !mdc.has(l.stage) && net(l) >= CABLE_CUT);
      const stages = ORDER_STAGES.filter((s) => mdc.has(s)).map((s) => s.toLowerCase()).join(", ");
      notPlanned.push({ orderText, reason: `Complete (MD mark)${whole ? "" : `: ${stages}`}` });
      np5("mdComplete", whole ? {} : { stages });
      if (whole) continue;
    }
    if (r.htDone.includes(o.prodOrder) || ppc.has(o.prodOrder)) continue;
    const hold = routes.notPlanned?.[o.prodOrder];
    if (hold) {
      notPlanned.push({ orderText, reason: hold });
      np5("decision");
      continue;
    }
    // An order in the Card No. 3 route table is planned as Card No. 3 plans it; older rule decisions give way.
    const dec = routes.lt[o.prodOrder] ? undefined : decision.get(o.prodOrder);
    const supply = (o.supplyFrom ?? "").trim();
    const freeStock = !!supply && supply !== "-" && !/^manufacture$/i.test(supply);
    if (dec?.plan === false) {
      notPlanned.push({ orderText, reason: dec.reason });
      np5(freeStock ? "supply" : "decision");
      continue;
    }
    if (freeStock) {
      notPlanned.push({ orderText, reason: `Club & Run "Supply from" = ${supply} – not manufactured` });
      np5("supply");
      continue;
    }
    if (/ABJ/i.test(o.party ?? "")) {
      notPlanned.push({ orderText, reason: "ABJ order – not made at Kharagpur" });
      np5("abj");
      continue;
    }
    if (!open) {
      const pending = (o.pendingFrom ?? "").trim();
      if (pending && pending !== "-" && !/complete|done|nil/i.test(pending)) {
        notPlanned.push({ orderText, reason: `Balance mismatch: Club & Run shows ${pending} pending, SFG shows nothing pending – run the SFG sync / to confirm` });
        np5("mismatch", { sfgQty: 0 });
      } else np5("complete");
      continue;
    }
    const stage = (s: string) => lines.filter((l) => l.stage === s);
    const one = (s: string) => stage(s)[0];
    const head = { k: shortNo(o.prodOrder), po: o.prodOrder, mc: o.mcNo ?? "", party, lot: o.lotNo ?? "" };
    const bomOf = (l?: Line) => {
      const b = l?.sfgBom ?? null;
      if (b) bomUsed.add(b);
      return b;
    };
    const isAcsr = routes.acsr.includes(o.prodOrder) || /ACSR/i.test(`${o.cable ?? ""} ${lines.map((l) => l.sfgItem).join(" ")}`);
    if (isHt) {
      if (!routes.htSeq.includes(o.prodOrder)) {
        notPlanned.push({ orderText, reason: "HT order not in the MD's Sioplas 4 sequence – MD to add it" });
        np5("htSeq");
        continue;
      }
      const c = one("CONDUCTOR");
      const i = one("INSULATION");
      const size = sizeOf(i?.sfgItem ?? c?.sfgItem ?? String(o.sizeSqmm ?? ""));
      const kv = routes.ht[o.prodOrder]?.kv ?? (/33\s*KV/i.test(`${i?.sfgItem ?? ""} ${o.insulation ?? ""}`) ? 33 : 11);
      ht.push({ ...head, cable: `3C×${size} XLPE ${kv} kV`, kv, sz: `${size} sq mm`, C: condBal(c), I: condBal(i), bomC: bomOf(c), bomI: bomOf(i), ...(c ? { cn: c.sfgItem } : {}) });
      continue;
    }
    if (isAcsr) {
      const l = one("FINISH") ?? one("CONDUCTOR");
      const drum = drumOf.get(o.prodOrder);
      if (!drum) drumMissing.push({ machine: "Skip 8 / Skip 10", prodOrder: o.prodOrder });
      const nm = /ACSR\s*:?\s*([A-Z]+)/i.exec(`${o.cable ?? ""} ${l?.sfgItem ?? ""}`)?.[1] ?? "";
      acsr.push({ ...head, cable: `ACSR ${nm.charAt(0).toUpperCase()}${nm.slice(1).toLowerCase()} ${o.sizeSqmm ?? sizeOf(l?.sfgItem ?? "")} sq mm`.replace(/\s+/g, " "), bal: cableBal(l), m: "", bom: bomOf(l) ?? "", drum: drum?.drumSize ?? "", mpd: drum ? Math.round(drum.drumKm * 1000) : 0 });
      continue;
    }
    // LT cable
    const route = routes.lt[o.prodOrder];
    if (!route) confirm(`${party} ${o.prodOrder}: not in the Card No. 3 route table – planned on the default route by size (MS-14 / MS-11, Extruder 22, Laying 5 / 7, Extruder 52) – Mukesh to confirm`);
    const ocLines = lines.filter((l) => /OUTER\s*CORE/i.test(l.sfgItem));
    const conds = stage("CONDUCTOR");
    const inss = stage("INSULATION").filter((l) => !ocLines.includes(l));
    const sizes = [...new Set([...conds, ...inss].map((l) => sizeOf(l.sfgItem)))].filter(Number.isFinite).sort((a, b) => b - a);
    const laying = one("LAYING");
    const finish = one("FINISH");
    const abc = route?.abc ?? /AB\s*CABLE|AERIAL BUNCH/i.test(`${o.cable ?? ""} ${finish?.sfgItem ?? ""}`);
    const base = (laying ?? finish)?.netQty ?? 0;
    const rank: Record<string, number> = { FULL: 0, HALF: 1, LIGHTING: 2, MSGR: 3 };
    const parts: LtPart[] = sizes.map((size) => {
      const c = conds.find((l) => sizeOf(l.sfgItem) === size);
      const i = inss.find((l) => sizeOf(l.sfgItem) === size);
      const txt = `${c?.sfgItem ?? ""} ${i?.sfgItem ?? ""}`;
      const type = route?.types?.[String(size)] ?? (/MES+ENGER|MAS+ANGER|MSGR/i.test(txt) ? "MSGR" : /LIGHT|STREET/i.test(txt) ? "LIGHTING" : sizes.length > 1 && size === Math.min(...sizes) ? "HALF" : "FULL");
      const r_ = base > 0 && (i ?? c) ? Math.round(((i ?? c)!.netQty / base) * 100) / 100 : 1;
      if (!(base > 0)) confirm(`${party} ${o.prodOrder}: no laying / finish line in SFG – cores per cable taken as 1 – to confirm`);
      return [type, `${size} sq mm`, r_, condBal(c), condBal(i), bomOf(c), bomOf(i), ...(c ? [c.sfgItem] : [])] as LtPart;
    }).sort((a, b) => rank[a[0]] - rank[b[0]] || sizeOf(b[1]) - sizeOf(a[1]));
    const oc = ocLines.length ? Object.fromEntries(parts.map((p) => [p[0], bomOf(ocLines.find((l) => sizeOf(l.sfgItem) === sizeOf(p[1]))) ?? ""]).filter(([, b]) => b)) : undefined;
    // MD 10-Dec-26: Laying 5 work goes to DT-9 (Laying 5 only for md.laying5 orders); AB cable with a PVC outer core to DT-9
    let lay = route?.lay ?? (abc ? "ABC" : maxSizeOf(sizes) <= 35 ? "Laying 7" : "Laying 5");
    if (routes.md.dec10) {
      const sq = o.sizeSqmm ?? maxSizeOf(sizes);
      if (abc && oc && Object.keys(oc).length) lay = "DT-9";
      else if (lay === "Laying 5" && !routes.md.laying5?.includes(head.k)) {
        if (dt9Ok(sq, o.cores ?? 0)) lay = "DT-9";
        else confirm(`${party} ${o.prodOrder}: ${o.cores ?? "?"}C×${sq} below the DT-9 minimum size – kept on Laying 5 – MD to confirm`);
      }
      if (lay === "DT-9" && !abc && !shapeOf(parts[0]?.[7])) confirm(`${party} ${o.prodOrder}: SFG conductor name says neither shaped nor compact – DT-9 planned at 8 km/day (shaped) – to confirm`);
    }
    const armLine = one("ARMOURING");
    const armOf = () => {
      for (const b of bomBy.get(armLine?.sfgBom ?? "") ?? []) {
        const s = /STEEL STRIP\s*([\d.]+)\s*[*xX×]\s*([\d.]+)/i.exec(b.material);
        if (s) return `Strip ${s[1]}×${s[2]}`;
        const w = /STEEL WIRE\s*([\d.]+)/i.exec(b.material);
        if (w) return `Wire ${w[1]}`;
      }
      return "–";
    };
    const insBom = (bomBy.get(inss[0]?.sfgBom ?? "") ?? []).map((b) => b.material.toUpperCase()).join(" ");
    const fgType = (lines.find((l) => l.fgType)?.fgType ?? "").toUpperCase();
    const over = r.bigSmall.overrides[o.prodOrder];
    const maxSize = Math.max(0, ...sizes);
    const order: LtOrder = {
      ...head,
      ...(o.cores ? { cores: o.cores } : {}),
      cable: `${o.cores ?? ""}C×${o.sizeSqmm ?? maxSize} ${o.cable && /STRIP/i.test(o.cable) ? "Al strip" : o.cable && /WIRE/i.test(o.cable) ? "Al wire" : "Al"} ${o.insulation ?? ""}`.replace(/\s+/g, " ").trim(),
      big: route?.big ?? (over ? over === "big" : /BIG/.test(fgType) ? true : /SMALL/.test(fgType) ? false : maxSize >= 95),
      parts,
      L: abc ? cableBal(laying ?? finish) : cableBal(laying), N: abc ? 0 : cableBal(one("INNER")), A: abc || route?.kgpUpto ? 0 : cableBal(armLine), F: abc || route?.kgpUpto ? 0 : cableBal(finish),
      cond: route?.cond ?? (sizes.some((s) => s > 300) ? "MS-11" : "MS-14"),
      ...(route?.pcond ? { pcond: route.pcond } : {}),
      ...(route?.insm ? { insm: route.insm } : {}),
      lay,
      sh: route?.sh ?? "Extruder 52",
      arm: route?.arm ?? (abc ? "–" : armOf()),
      bomL: bomOf(laying), bomN: bomOf(one("INNER")), bomA: bomOf(armLine), bomF: bomOf(finish),
      ins: route?.ins ?? (/PVC/.test(insBom) && !/XLPE/.test(insBom) ? "PVC" : "XLPE"),
      ...(route?.taped ? { taped: true } : {}),
      ...(abc ? { abc: true } : {}),
      ...(oc && Object.keys(oc).length ? { oc } : {}),
      ...(route?.note ? { route: route.note } : {}),
    };
    // CR-D-19: a later stage with more done than the one before it is kept as SFG has it, to confirm.
    const chain = [laying, one("INNER"), armLine, finish].filter((l): l is Line => !!l && !mdc.has(l.stage));
    for (let i = 1; i < chain.length; i++) {
      const [a, b] = [chain[i - 1], chain[i]];
      if (b.doneQty <= a.doneQty + CABLE_CUT) continue;
      const cap = (s: string) => s[0] + s.slice(1).toLowerCase();
      doubtful.push({ stages: `${cap(a.stage)} / ${cap(b.stage)}`, prodOrder: o.prodOrder, valueUsed: `${cap(b.stage)} done ${b.doneQty.toFixed(2)} km · ${cap(a.stage)} done ${a.doneQty.toFixed(2)} km` });
    }
    lt.push(order);
  }
  // SFG orders with work left in no approved lot (4.1 (3)).
  const planned = new Set(clubOrders.map((o) => o.prodOrder));
  const outside = [...linesBy].filter(([po, ls]) => po.startsWith("P7") && !planned.has(po) && !ppc.has(po) && !unapproved.has(po) && ls.some((l) => l.netQty - l.doneQty >= CABLE_CUT)).map(([po]) => po).sort();
  if (outside.length) notPlanned.push({ orderText: `${outside.length} SFG orders: ${outside.map((po) => po.slice(-3)).join(", ")}`, reason: "Not in any approved lot" });
  const clubOf = new Map(t.orders.map((o) => [o.prodOrder, o]));
  for (const po of outside) {
    const o = clubOf.get(po);
    notPlanned5.push({ customer: partyOf(o?.party ?? t.sfgOrders.find((s) => s.prodOrder === po)?.party ?? null), prodOrder: po, lot: o?.lotNo ?? "–", cable: "", kind: o?.lotNo ? "lotNotApproved" : "noLot" });
  }

  // BOM of every line used, with Card No. 3's short material names.
  const bom: No3Input["bom"] = {};
  for (const b of bomUsed) {
    const list = (bomBy.get(b) ?? []).filter((x) => x.kgPerKm !== 0).toSorted((a, b2) => a.lineNo - b2.lineNo);
    if (list.length) bom[b] = list.map((x) => [shortMat(x.material), x.kgPerKm]);
  }
  const lotRun = Object.fromEntries(t.lots.map((l) => [l.lotNo, l.runOrder]));
  const input: No3Input = { dataTime: sfgAsOf, bom, lotRun, lt, ht, htSeq: routes.htSeq.map(shortNo), acsr, men: Object.fromEntries(t.men.map((m) => [m.machine, m.menPerShift ?? "–"])), md: routes.md };
  // A job with no BOM: the planner cannot rate an extruder without the compound kg per km.
  for (const o of lt) {
    for (const [, sz, , c, i, bC, bI] of o.parts) {
      if (c > 0 && !(bC && bom[bC])) bomMissing.push({ machine: `Conductor ${sz}`, prodOrder: o.po });
      if (i > 0 && !(bI && bom[bI])) bomMissing.push({ machine: `Insulation ${sz}`, prodOrder: o.po });
    }
    for (const [st, q, b] of [["Inner sheath", o.N, o.bomN], ["Armouring", o.A, o.bomA], ["Outer sheath", o.F, o.bomF]] as const) if (q > 0 && !(b && bom[b])) bomMissing.push({ machine: st, prodOrder: o.po });
  }
  for (const m of bomMissing) confirm(`BOM line missing for ${m.prodOrder} ${m.machine.toLowerCase()} – BOM to add`);
  // An order whose extruder stage has no BOM cannot be planned: kept out, listed, and the rest is planned.
  const noBom = new Set(bomMissing.filter((m) => /Insulation|sheath/i.test(m.machine)).map((m) => m.prodOrder));
  for (const po of noBom) {
    const o = lt.find((x) => x.po === po)!;
    notPlanned.push({ orderText: `${o.party} ${po} (${o.lot}, ${o.cable})`, reason: "BOM line missing in SFG for an extruder stage – not planned until the BOM is added" });
  }
  input.lt = lt.filter((o) => !noBom.has(o.po));

  const plan = planNo3(input, d0);
  const dayOf = (d: number) => addDays(d0, d);
  const all = cardRows(plan, input, d0, group);
  const halts: Halt[] = all.filter((x) => x.feedStatus === "halt").map((x) => ({ machine: x.machine, day: x.day, note: "Changeover halt", detail: "33 / 11 kV change – 1-day halt (MD)" }));
  const rows = all.filter((x) => x.feedStatus !== "halt").map((x, i) => ({ ...x, rowNo: i + 1 }));
  if (plan.ms11 && !plan.dec11) {
    confirm("MS-11 full / MS-11 split / MS-19 capacity – MS-11 planned at 7 core km a shift – Praveen to confirm");
    if (plan.ms11.mode !== "MS-11 single") confirm(`37-wire need ${plan.ms11.need37} core km a day is above 14 – MS-19 + MS-11 split needed but not planned (capacity to confirm) – MD to confirm`);
  }
  for (const [k, v] of Object.entries(plan.left)) confirm(`Not finished in the 120-day plan: ${k} ${v.toFixed(2)} – to check`);
  const work = rows.filter((x) => x.qty > 0);
  return {
    rows, notPlanned, toConfirm, periodEnd: work.length ? work.map((x) => x.day).sort().at(-1)! : null, bottleneck: "Armouring 5",
    notPlanned5, bomMissing, drumMissing, halts, doubtful, checks: no3Checks(plan, d0, sfgAsOf, dayOf), input,
  };
}
