// Card 1 plan, guide v4 section 4 (docs/26th nov/KGP_Card1_Developer_Guide_v4.md). Pure and fixed: the same tables
// and rules always give the same rows. Every rate, route, cap and sequence comes from the rules (rules.ts).
import { addDays, dMon } from "./calendar.ts";
import { innerTargets, type Rules } from "./rules.ts";
import type { Day, Feed, PlanRow } from "./sheet.ts";
import type { Tables } from "./sources.ts";
import { ORDER_STAGES } from "../club/club.ts";

type Line = Tables["lines"][number];
type Piece = { qty: number; machine: string | null; day: number };
type Mat = { material: string; kg: number };

/** Stock as a first-in-first-out list of pieces. What is made today is `incoming` until the day ends (4.3, 4.4). */
class Stock {
  pieces: Piece[] = [];
  incoming = 0;
  readonly opening: number;
  constructor(opening: number) {
    this.opening = Math.max(0, opening);
    if (this.opening > 0) this.pieces.push({ qty: this.opening, machine: null, day: -1 });
  }
  get now() {
    return this.pieces.reduce((s, p) => s + p.qty, 0);
  }
  get all() {
    return this.now + this.incoming;
  }
  take(q: number): Piece[] {
    const used: Piece[] = [];
    while (q > 1e-9 && this.pieces.length) {
      const p = this.pieces[0];
      const part = Math.min(p.qty, q);
      used.push({ ...p, qty: part });
      p.qty -= part;
      q -= part;
      if (p.qty <= 1e-9) this.pieces.shift();
    }
    return used;
  }
}

/** One core size of an LT order: its conductor and insulation lines (paired by size, 3.1). */
type Core = { size: number; cond?: Line; ins?: Line; condBal: number; insBal: number; share: number; half: boolean; condStock: Stock; insStock: Stock; route?: Rules["conductorRoute"][number] };
type Stage = { line: Line; bal: number };
type Ord = {
  po: string;
  short: string;
  party: string;
  lot: string;
  lotRun: number;
  mc: string;
  partyCable: string;
  cableText: string;
  big: boolean;
  kind: "lt" | "ht" | "acsr";
  cores: Core[];
  laying?: Stage;
  inner?: Stage;
  arm?: Stage;
  finish?: Stage;
  laid: Stock;
  innerS: Stock;
  armoured: Stock;
  layMachine: string;
  sheathMachine: string;
  insMachine: string;
  kv: number;
  mdFirst: boolean;
  /** Conductor made so far (done + planned), for the IS / Normal split. */
  condMade: number;
  split?: NonNullable<Rules["orderDecisions"][number]["conductorSplit"]>;
};

export type NotPlanned = { orderText: string; reason: string };
/** The 8 cards (guide 1, 3): one not-planned order with the kind of reason; the reason code is given from R2 later. */
export type NotPlanned5 = {
  customer: string; prodOrder: string; lot: string; cable: string;
  kind: "decision" | "supply" | "abj" | "mismatch" | "htSeq" | "acsrList" | "noLot" | "lotNotApproved" | "complete" | "mdComplete";
  crQty?: number | null; sfgQty?: number;
  /** mdComplete: the marked stages when not the whole order, e.g. "conductor, insulation, laying". */
  stages?: string;
};
/** An off day with a note instead of a job line, e.g. the Sioplas 4 kV changeover (27-Nov-26). */
export type Halt = { machine: string; day: Day; note: string; detail: string };
export type Card1Plan = {
  rows: PlanRow[]; notPlanned: NotPlanned[]; toConfirm: string[]; periodEnd: Day | null; bottleneck: string | null;
  /** The 8 cards: not planned with reason kinds, and jobs with no BOM line / no FG drum (R2 autoToConfirm). */
  notPlanned5: NotPlanned5[]; bomMissing: { machine: string; prodOrder: string }[]; drumMissing: { machine: string; prodOrder: string }[];
  halts: Halt[];
  /** CR-D-19: a later stage with more done in SFG than the stage before it; kept as SFG has it, to confirm. */
  doubtful: { stages: string; prodOrder: string; valueUsed: string }[];
};

const sizeOf = (s: string) => Number(/\d+(\.\d+)?/.exec(s)?.[0] ?? NaN);
const firstNum = (s: string) => Number(/\d+(\.\d+)?/.exec(s)?.[0]);
const kgText = (kg: number) => Math.round(kg).toLocaleString("en-US");
const titleCase = (s: string) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/**
 * MD 27-Nov-26: an order with something still open in SFG goes to the PPC page, not the plan, when every SFG stage is
 * over 99% done or ERP (Oracle) shows FG produced over 99% of FG ordered.
 */
export const ppcOrders = (t: Pick<Tables, "lines" | "sfgOrders">) => {
  const erpDone = new Set(t.sfgOrders.filter((o) => o.fgNet && (o.fgDone ?? 0) / o.fgNet > 0.99).map((o) => o.prodOrder));
  return new Set(
    [...Map.groupBy(t.lines.filter((l) => l.netQty > 0), (l) => l.prodOrder)]
      .filter(([po, ls]) => ls.some((l) => l.balance > 0.05) && (erpDone.has(po) || ls.every((l) => l.doneQty / l.netQty > 0.99)))
      .map(([po]) => po),
  );
};

export function planCard1(t: Tables, d0: Day, r: Rules): Card1Plan {
  const ppc = ppcOrders(t);
  // FG status UNAPPROVED in ERP: not for Club & Run (CR-B-05), so not listed as "not in any lot" either.
  const unapproved = new Set(t.sfgOrders.filter((o) => !/^yes$/i.test(o.approved ?? "")).map((o) => o.prodOrder));
  const L = r.limits;
  const done0 = L.completeBelow;
  const bal = (l?: Line) => (l && l.balance >= done0 ? l.balance : 0);
  const bomBy = Map.groupBy(t.bom, (b) => b.sfgBom);
  const linesBy = Map.groupBy(t.lines, (l) => l.prodOrder);
  const machineOf = new Map(r.machines.map((m) => [m.machine, m]));
  const group = (m: string) => machineOf.get(m)?.group ?? m;
  const toConfirm: string[] = [];
  const confirm = (s: string) => {
    if (!toConfirm.includes(s)) toConfirm.push(s);
  };
  const notPlanned: NotPlanned[] = [];
  const notPlanned5: NotPlanned5[] = [];
  const bomMissing: Card1Plan["bomMissing"] = [];
  const drumMissing: Card1Plan["drumMissing"] = [];
  const halts: Halt[] = [];
  const doubtful: Card1Plan["doubtful"] = [];
  const decision =new Map(r.orderDecisions.map((d) => [d.order, d]));
  const md = /×\s*(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)/.exec(L.mdFirstOwnCap)!;
  const [mdTimes, mdPlus] = [Number(md[1]), Number(md[2])];
  const [clsB, clsM] = [firstNum(L.sizeClass.b), firstNum(L.sizeClass.m)];
  const sizeClass = (size: number) => (size >= clsB ? "b" : size >= clsM ? "m" : "s") as "b" | "m" | "s";
  const mdFirstShorts = new Set(Object.values(r.mdFirst).flat());
  const e51 = new Set(r.sheathRoute["Extruder 51"].orders);
  const e35 = new Set(r.insulationRoute["Extruder 35"].orders);
  const htSeq = new Map(r.htSequence.map((h) => [h.order, h]));
  const acsrOf = new Map(r.acsr.map((a) => [a.order, a]));
  const drumOf = new Map(t.drums.map((d) => [d.prodOrder, d]));
  const htRoute = r.conductorRoute.find((c) => c.htAll);
  const notFoundDrum = String((r as { acsrDrums?: { notFound?: string } }).acsrDrums?.notFound ?? "Drum size not in RM Requirement sheet – Samrat to fill (no drums counted)");

  // ── materials of a job (4.3): BOM of its SFG item × quantity ──
  const materials = (line: Line | undefined, q: number): { list: Mat[]; text: string } => {
    const bom = (bomBy.get(line?.sfgBom ?? "") ?? []).filter((b) => b.kgPerKm !== 0).toSorted((a, b) => a.lineNo - b.lineNo);
    if (!bom.length) {
      if (line) confirm(`BOM line missing for ${line.prodOrder} ${line.stage.toLowerCase()} item ${line.sfgItem} – BOM to add`);
      return { list: [], text: "BOM to add" };
    }
    const list = bom.map((b) => ({ material: b.material.trim(), kg: q * b.kgPerKm }));
    return { list, text: list.map((m) => `${m.material} ${kgText(m.kg)} kg`).join(" · ") };
  };
  /** Compound of an item and its kg per km (3.1). */
  const compound = (line?: Line) => {
    const bom = bomBy.get(line?.sfgBom ?? "") ?? [];
    const all = bom.map((b) => b.material.toUpperCase()).join(" ");
    const name = ["HDPE", "XLPE", "PVC"].find((c) => all.includes(c)) ?? "Compound – BOM to add";
    return { name, kg: bom.filter((b) => b.material.toUpperCase().includes(name)).reduce((s, b) => s + b.kgPerKm, 0) };
  };
  const armourOf = (line?: Line) => {
    for (const b of bomBy.get(line?.sfgBom ?? "") ?? []) {
      const strip = /STEEL STRIP\s*([\d.]+)\s*[*xX×]\s*([\d.]+)/i.exec(b.material);
      if (strip) return `Strip ${strip[1]}×${strip[2]}`;
      const wire = /STEEL WIRE\s*([\d.]+)/i.exec(b.material);
      if (wire) return `Wire ${wire[1]} mm`;
    }
    return "Armour – BOM to add";
  };

  // ── 4.1 which orders are planned ──
  const lotBy = new Map(t.lots.map((l) => [l.lotNo, l]));
  // Approved by MD; a lot the dashboard holds back from the plant (Club & Run plan 1.5, sent to plant = no) waits.
  const approved = (lotNo: string | null) => {
    const l = lotNo ? lotBy.get(lotNo) : undefined;
    return !!l && l.approvedByMd && l.sentToPlant !== false;
  };
  const clubOrders = t.orders
    .filter((o) => approved(o.lotNo))
    .sort((a, b) => lotBy.get(a.lotNo!)!.runOrder - lotBy.get(b.lotNo!)!.runOrder || (a.runOrderInLot ?? 1e9) - (b.runOrderInLot ?? 1e9) || a.prodOrder.localeCompare(b.prodOrder));
  const partyOf = (p: string | null) => (p ? (r.partyShort[p.trim()] ?? p.trim().split(/\s+/)[0]) : "–");
  /** Club & Run balance of the stage it says is pending (guide 1, 3: BALANCE_MISMATCH crQty); null when none matches. */
  const pendingQty = (o: Tables["orders"][number], pending: string) =>
    (/finish|outer/i.test(pending) ? o.finishBalKm : /armour/i.test(pending) ? o.armouringBalKm : /inner/i.test(pending) ? o.innerBalKm : /lay/i.test(pending) ? o.layingBalKm : /insul/i.test(pending) ? o.insulationBalCoreKm : /cond/i.test(pending) ? o.conductorBalCoreKm : null) ?? null;

  const orders: Ord[] = [];
  for (const o of clubOrders) {
    const lines = linesBy.get(o.prodOrder) ?? [];
    const party = partyOf(o.party);
    const cableShort = [o.cores && o.sizeSqmm ? `${o.cores}C×${o.sizeSqmm}` : "", o.insulation ?? ""].filter(Boolean).join(" ");
    const orderText = `${party} ${o.prodOrder} (${[o.lotNo, cableShort].filter(Boolean).join(", ")})`;
    const dec = decision.get(o.prodOrder);
    const supply = (o.supplyFrom ?? "").trim();
    const freeStock = !!supply && supply !== "-" && !/^manufacture$/i.test(supply);
    const np5 = (kind: NotPlanned5["kind"], extra: Partial<NotPlanned5> = {}) => notPlanned5.push({ customer: party, prodOrder: o.prodOrder, lot: o.lotNo ?? "–", cable: cableShort, kind, ...extra });
    // CR-B-08: stages the MD marked Complete are never planned, whatever SFG shows; listed as not planned.
    const mdc = new Set(o.mdComplete ?? []);
    if (mdc.size) {
      const whole = lines.every((l) => bal(l) <= 0 || mdc.has(l.stage));
      const stages = ORDER_STAGES.filter((s) => mdc.has(s)).map((s) => s.toLowerCase()).join(", ");
      notPlanned.push({ orderText, reason: `Complete (MD mark)${whole ? "" : `: ${stages}`}` });
      np5("mdComplete", whole ? {} : { stages });
      if (whole) continue;
    }
    if (r.htDone.includes(o.prodOrder) || ppc.has(o.prodOrder)) continue; // HT core the MD says is complete; PPC
    if (dec?.plan === false) { notPlanned.push({ orderText, reason: dec.reason }); np5(freeStock ? "supply" : "decision"); }
    else if (supply && supply !== "-" && !/^manufacture$/i.test(supply)) { notPlanned.push({ orderText, reason: `Club & Run "Supply from" = ${supply} – not manufactured` }); np5("supply"); }
    else if (/ABJ/i.test(o.party ?? "")) { notPlanned.push({ orderText, reason: "ABJ order – not made at Kharagpur" }); np5("abj"); }
    else if (!lines.some((l) => bal(l) > 0)) {
      const pending = (o.pendingFrom ?? "").trim();
      if (pending && pending !== "-" && !/complete|done|nil/i.test(pending)) { notPlanned.push({ orderText, reason: `Club & Run shows ${pending} pending, SFG shows nothing pending – to confirm` }); np5("mismatch", { crQty: pendingQty(o, pending), sfgQty: 0 }); }
      else np5("complete"); // nothing left: listed on the 8 cards only when the MD gave it a reason code (R2)
    } else {
      const ht = htSeq.has(o.prodOrder) || o.prodOrder.startsWith("P1");
      const acsr = acsrOf.has(o.prodOrder) || /ACSR/i.test(`${o.cable ?? ""} ${lines.map((l) => l.sfgItem).join(" ")}`);
      if (ht && !htSeq.has(o.prodOrder)) { notPlanned.push({ orderText, reason: "HT order not in the MD's Sioplas 4 sequence – MD to add it" }); np5("htSeq"); }
      else if (acsr && !acsrOf.has(o.prodOrder)) { notPlanned.push({ orderText, reason: "ACSR order not in the MD's Skip 8 / Skip 10 list – MD to add it" }); np5("acsrList"); }
      else orders.push(makeOrder(o, lines, party, ht ? "ht" : acsr ? "acsr" : "lt"));
    }
  }
  // 4.1 (3): SFG orders with work left that are in no approved lot, listed once.
  const planned = new Set(clubOrders.map((o) => o.prodOrder));
  const outside = [...linesBy].filter(([po, ls]) => po.startsWith("P7") && !planned.has(po) && !ppc.has(po) && !unapproved.has(po) && ls.some((l) => bal(l) > 0)).map(([po]) => po).sort();
  if (outside.length) notPlanned.push({ orderText: `${outside.length} SFG orders: ${outside.map((po) => po.slice(-3)).join(", ")}`, reason: "Not in any approved lot" });
  const clubOf = new Map(t.orders.map((o) => [o.prodOrder, o]));
  for (const po of outside) {
    const o = clubOf.get(po);
    const lot = o?.lotNo ?? null;
    notPlanned5.push({ customer: partyOf(o?.party ?? t.sfgOrders?.find((s) => s.prodOrder === po)?.party ?? null), prodOrder: po, lot: lot ?? "–", cable: "", kind: lot ? "lotNotApproved" : "noLot" });
  }

  function makeOrder(o: Tables["orders"][number], lines: Line[], party: string, kind: Ord["kind"]): Ord {
    const short = o.prodOrder.slice(-3);
    const mdc = new Set(o.mdComplete ?? []);
    const openBal = (l?: Line) => (l && mdc.has(l.stage) ? 0 : bal(l)); // CR-B-08
    const stage = (s: string) => lines.filter((l) => l.stage === s);
    const one = (s: string): Stage | undefined => {
      const l = stage(s)[0];
      return l ? { line: l, bal: openBal(l) } : undefined;
    };
    const fgType = (lines.find((l) => l.fgType)?.fgType ?? "").toUpperCase();
    const over = r.bigSmall.overrides[o.prodOrder];
    const big = over ? over === "big" : /BIG/.test(fgType) ? true : /SMALL/.test(fgType) ? false : kind === "ht";
    const laying = one("LAYING");
    const sizes = [...new Set([...stage("CONDUCTOR"), ...stage("INSULATION")].map((l) => sizeOf(l.sfgItem)))].filter(Number.isFinite).sort((a, b) => b - a);
    const cores: Core[] = sizes.map((size) => {
      const cond = stage("CONDUCTOR").find((l) => sizeOf(l.sfgItem) === size);
      const ins = stage("INSULATION").find((l) => sizeOf(l.sfgItem) === size);
      const share = ins && laying && laying.line.netQty > 0 ? ins.netQty / laying.line.netQty : 1;
      const route = kind === "ht" ? htRoute : r.conductorRoute.find((c) => !c.htAll && c.orders?.includes(short) && (c.sizeSqmm === undefined || c.sizeSqmm === size));
      return {
        size, cond, ins, share, route, half: sizes.length > 1 && size === Math.min(...sizes),
        condBal: openBal(cond), insBal: openBal(ins),
        condStock: new Stock((cond?.doneQty ?? 0) - (ins?.doneQty ?? 0)),
        insStock: new Stock((ins?.doneQty ?? 0) - (laying?.line.doneQty ?? 0) * share),
      };
    });
    const [inner, arm, finish] = [one("INNER"), one("ARMOURING"), one("FINISH")];
    // CR-D-19: a later stage with more done than the stage before it (e.g. 303: inner 1.0 km on 0.5 km laid) is a doubtful
    // SFG entry. Kept as SFG has it; listed to confirm against Mukesh. Cable stages only: all in km.
    const chain = [laying, inner, arm, finish].filter((s): s is Stage => !!s && !mdc.has(s.line.stage));
    for (let i = 1; i < chain.length; i++) {
      const [a, b] = [chain[i - 1].line, chain[i].line];
      if (b.doneQty <= a.doneQty + done0) continue;
      const [na, nb] = [cap(a.stage.toLowerCase()), cap(b.stage.toLowerCase())];
      doubtful.push({ stages: `${na} / ${nb}`, prodOrder: o.prodOrder, valueUsed: `${nb} done ${b.doneQty.toFixed(2)} km · ${na} done ${a.doneQty.toFixed(2)} km` });
      confirm(`${party} ${o.prodOrder}: SFG shows ${nb.toLowerCase()} done ${b.doneQty.toFixed(2)} km but ${na.toLowerCase()} done only ${a.doneQty.toFixed(2)} km – Mukesh to confirm`);
    }
    const between = (a?: Stage, b?: Stage) => new Stock(a && b ? a.line.doneQty - b.line.doneQty : 0);
    const kv = htSeq.get(o.prodOrder)?.kv ?? firstNum(o.insulation ?? "");
    const strip = /STRIP/i.test(o.cable ?? "") ? "strip" : /WIRE/i.test(o.cable ?? "") ? "wire" : "";
    const acsrText = () => {
      const src = `${o.cable ?? ""} ${stage("CONDUCTOR")[0]?.sfgItem ?? ""}`;
      const nm = /ACSR\s*:?\s*([A-Z]+)/i.exec(src)?.[1] ?? "";
      return `ACSR ${titleCase(nm)} ${o.sizeSqmm ?? sizeOf(stage("CONDUCTOR")[0]?.sfgItem ?? "")} sq mm`.replace(/\s+/g, " ");
    };
    const cableText =
      kind === "acsr" ? acsrText()
      : kind === "ht" ? `3C×${sizes[0] ?? o.sizeSqmm} Al ${kv} kV HT core`
      : `${o.cores}C×${o.sizeSqmm} Al ${strip} ${o.insulation ?? ""}${/RAILWAY/i.test(o.cable ?? "") ? " (railway)" : ""}`.replace(/\s+/g, " ").trim();
    const maxSize = Math.max(...sizes, 0);
    const condDone = cores.reduce((s, c) => s + (c.cond?.doneQty ?? 0), 0);
    if (kind === "lt") for (const c of cores) if (c.condBal > 0 && !c.route) confirm(`${party} ${o.prodOrder}: ${c.size} sq mm conductor has no machine in the rules (conductorRoute) – MD to set`);
    return {
      po: o.prodOrder, short, party, lot: o.lotNo ?? "", lotRun: lotBy.get(o.lotNo!)!.runOrder, mc: o.mcNo ?? "", cableText, partyCable: `${party} · ${cableText}`, big, kind, cores,
      laying, inner, arm, finish, laid: between(laying, inner), innerS: between(inner, arm), armoured: between(arm, finish),
      layMachine: maxSize <= r.layingRoute["Laying 7"].maxSizeSqmm ? "Laying 7" : "Laying 5",
      sheathMachine: e51.has(short) ? "Extruder 51" : "Extruder 52",
      insMachine: kind === "ht" ? "Sioplas 4" : e35.has(short) ? "Extruder 35" : "Extruder 22",
      kv, mdFirst: mdFirstShorts.has(short), condMade: condDone, split: decision.get(o.prodOrder)?.conductorSplit,
    };
  }

  const lt = orders.filter((x) => x.kind === "lt");
  const hts = r.htSequence.toSorted((a, b) => a.seq - b.seq).flatMap((h) => orders.filter((x) => x.kind === "ht" && x.po === h.order));
  const acsrs = orders.filter((x) => x.kind === "acsr");
  const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((s, x) => s + f(x), 0);
  const date = (d: number) => dMon(addDays(d0, d));
  const feed = (what: string, stock: Stock, used: Piece[], unit: string) => {
    const made = used.filter((p) => p.machine !== null);
    const span = () => {
      const [a, b] = [Math.min(...made.map((p) => p.day)), Math.max(...made.map((p) => p.day))];
      return `${[...new Set(made.map((p) => p.machine))].join(" and ")} on ${date(a)}${b > a ? `–${date(b)}` : ""}`;
    };
    if (!made.length) return `${cap(what)}: ready in stock (${stock.opening.toFixed(2)} ${unit})`;
    return made.length < used.length ? `${cap(what)}: part from stock, rest from ${span()}` : `${cap(what)}: from ${span()}`;
  };

  // Feeds as objects (guides v1, 3.2), beside the feed text the old card prints.
  const dayOf = (d: number) => addDays(d0, d);
  const feedOf = (what: string, used: Piece[], unit: string): Feed => {
    const made = used.filter((p) => p.machine !== null);
    if (!made.length) return { item: what, source: "STOCK", stockQty: +sum(used, (p) => p.qty).toFixed(2), unit };
    return {
      item: what, source: made.length < used.length ? "STOCK_MACHINE" : "MACHINE", fromMachine: [...new Set(made.map((p) => p.machine))].join(", "),
      firstDay: dayOf(Math.min(...made.map((p) => p.day))), lastDay: dayOf(Math.max(...made.map((p) => p.day))),
    };
  };
  const wdOf = (m: string) => r.machines.find((w) => w.workDaysFrom?.includes(m))?.machine ?? "WD14";
  const rodOf = (line?: Line) => ((bomBy.get(line?.sfgBom ?? "") ?? []).some((b) => /ALLOY/i.test(b.material)) ? "Alloy rod" : "Aluminium rod");
  /** Conductor on a skip / MS machine: rod from the RM store, drawn on its WD machine the same day. */
  const drawn = (m: string, d: number, line?: Line): Feed[] => [
    { item: rodOf(line), source: "RM_STORE" },
    { item: "Aluminium wire", source: "MACHINE", fromMachine: wdOf(m), firstDay: dayOf(d), lastDay: dayOf(d) },
  ];

  type Row = PlanRow & { d: number };
  const rows: Row[] = [];
  const campaign = new Map<string, { compound: string | null; days: number }>();
  const lastKv = { kv: null as number | null, haltLeft: 0 };
  const boilerNext: { x: Ord; q: number; madeOn: number; time: number }[] = [];
  let lastArmour: string | null = null;
  const insRate = (m: string, size: number) =>
    m === "Extruder 35" ? r.insulationRoute["Extruder 35"].rate : r.insulationRoute["Extruder 22"].rateBySize.toSorted((a, b) => b.minSqmm - a.minSqmm).find((x) => size >= x.minSqmm)!.rate;
  const tonnes = (m: string): Record<string, number> =>
    m === "Extruder 22" || m === "Extruder 35" ? r.insulationRoute[m].tonnesPerDay : m === "Extruder 51" || m === "Extruder 52" ? r.sheathRoute[m].tonnesPerDay : {};
  /** Ahead of an order: laying still to do on orders of earlier lots that use the same insulation machine. */
  const ahead = (x: Ord) => sum(lt.filter((y) => y.lotRun < x.lotRun && y.insMachine === x.insMachine), (y) => y.laying?.bal ?? 0);

  // ── 4.3 day loop ──
  for (let d = 0; d < L.horizonDays; d++) {
    const used = new Map<string, number>();
    const left = (m: string) => Math.max(0, 1 - (used.get(m) ?? 0));
    const kgUsed = new Map<string, number>();
    const made: [Stock, Piece][] = [];
    const job = (d_: number, m: string, x: Ord, q: number, rate: number, unit: string, o: { line?: Line; core?: string; feed: string; job: string; status?: PlanRow["feedStatus"]; into?: Stock; drumNote?: string | null; mats?: { list: Mat[]; text: string }; partyCable?: string; feeds?: Feed[]; jobSpec?: string; change?: boolean }) => {
      const time = rate > 0 ? q / rate : 0;
      if (d_ === d) used.set(m, (used.get(m) ?? 0) + time);
      if (o.into) {
        o.into.incoming += q;
        made.push([o.into, { qty: q, machine: m, day: d }]);
      }
      const mats = o.mats ?? materials(o.line, q);
      if (!o.mats && !mats.list.length && q > 0) bomMissing.push({ machine: m, prodOrder: x.po });
      rows.push({
        d: d_, version: "", rowNo: 0, day: addDays(d0, d_), process: group(m), machine: m, prodOrder: x.po, mc: x.mc, partyCable: o.partyCable ?? x.partyCable, lot: x.lot,
        qty: +q.toFixed(2), unit, sizeCore: o.core ?? "–", material: mats.text, feed: o.feed, feedStatus: o.status ?? "ok", job: o.job,
        drumNote: o.drumNote ?? null, materials: mats.list.map((m_) => ({ material: m_.material, kg: Math.round(m_.kg * 100) / 100 })), timeUsed: +time.toFixed(4),
        customer: x.party, cable: o.partyCable ?? x.cableText, jobSpec: o.jobSpec ?? o.job, change: o.change ?? false, feeds: o.feeds ?? [],
      });
    };
    const tonRoom = (m: string, c: { name: string; kg: number }) => {
      const tpd = tonnes(m)[c.name];
      return tpd === undefined || c.kg <= 0 ? Infinity : (tpd * 1000 - (kgUsed.get(`${m}|${c.name}`) ?? 0)) / c.kg;
    };
    const tonUse = (m: string, c: { name: string; kg: number }, q: number) => kgUsed.set(`${m}|${c.name}`, (kgUsed.get(`${m}|${c.name}`) ?? 0) + q * c.kg);
    const sizeCore = (c: Core) => `${c.size} sq mm – ${c.half ? "HALF" : "FULL"} core`;

    // Boiler 7: the HT core made on Sioplas 4 the day before.
    for (const b of boilerNext.splice(0)) {
      const ins = b.x.cores[0];
      job(d, "Boiler 7", b.x, b.q, b.q / b.time || 1, "core km", { line: ins?.ins, core: `${ins?.size} sq mm – ${b.x.kv} kV core`, feed: `HT core made on Sioplas 4 on ${date(b.madeOn)}`, job: "Curing, then to Poly Park", mats: { list: [], text: "–" }, feeds: [{ item: "HT core", source: "MACHINE", fromMachine: "Sioplas 4", firstDay: dayOf(b.madeOn), lastDay: dayOf(b.madeOn) }] });
    }

    // Step 1 – cable conductor.
    const tasks = lt.flatMap((x) => x.cores.filter((c) => c.condBal > done0 && c.route).map((c) => ({ x, c, m: c.route!.machine, rate: c.route!.rate })));
    const key = (k: (typeof tasks)[number]) => {
      const pos = (r.mdFirst[k.m] ?? []).indexOf(k.x.short);
      return pos >= 0 ? pos : 1000 + k.x.lotRun;
    };
    for (const k of tasks.toSorted((a, b) => key(a) - key(b) || a.c.condStock.all / a.c.share - b.c.condStock.all / b.c.share)) {
      const { x, c, m, rate } = k;
      const mdf = (r.mdFirst[m] ?? []).includes(x.short);
      if (!mdf && ahead(x) > L.layingAheadStopConductorKm) continue;
      const cls = sizeClass(c.size);
      const waiting = sum(lt.filter((y) => y.insMachine === x.insMachine && !y.mdFirst), (y) => sum(y.cores.filter((cc) => sizeClass(cc.size) === cls), (cc) => cc.condStock.all));
      const capW = L.conductorWaitingCap[x.insMachine]?.[cls] ?? Infinity;
      const room = mdf ? c.share * mdTimes + mdPlus - c.condStock.all : Math.min(capW - waiting, c.share * L.conductorOwnCapCoresTimes[cls] - c.condStock.all);
      const q = Math.min(c.condBal, left(m) * rate, room);
      if (q <= 0 || (q <= L.minQty && c.condBal > L.smallBalanceKm)) continue;
      // Laser 298: the first part of the split is one kind (IS), the rest another (Normal); a job crossing it is two lines.
      const parts: [number, string, Feed[]][] = [];
      const first = x.split?.find((s) => s.firstCoreKm);
      if (first && x.split) {
        const rest = x.split.find((s) => s.rest);
        const a = Math.max(0, Math.min(q, first.firstCoreKm! - x.condMade));
        const type = (tag: string): Feed["source"] => (/^IS$/i.test(tag) ? "COND_TYPE_IS" : "COND_TYPE_NORMAL");
        if (a > 1e-9) parts.push([a, ` · ${first.tag} conductor (first ${first.firstCoreKm} core km)`, [{ item: "Conductor type", source: type(first.tag), stockQty: +x.condMade.toFixed(2), unit: "core km" }]]);
        if (q - a > 1e-9) parts.push([q - a, ` · ${rest?.tag ?? "Normal"} conductor (${first.firstCoreKm} core km ${first.tag} already made)`, [{ item: "Conductor type", source: type(rest?.tag ?? "Normal"), stockQty: first.firstCoreKm!, unit: "core km" }]]);
      } else parts.push([q, "", []]);
      const core19 = c.route!.coreFirstOn;
      for (const [qq, tail, typeFeed] of parts) {
        c.condBal -= qq;
        x.condMade += qq;
        job(d, m, x, qq, rate, "core km", { line: c.cond, core: sizeCore(c), feed: "Aluminium rod from store, drawn on WD14", job: `Conductor${tail}${core19 ? ` · 19-wire: 7-wire core from ${core19} the day before` : ""}`, into: c.condStock,
          jobSpec: "Conductor", feeds: [...drawn(m, d, c.cond), ...(core19 ? [{ item: "7-wire core", source: "MACHINE" as const, fromMachine: core19, firstDay: dayOf(d - 1), lastDay: dayOf(d - 1) }] : []), ...typeFeed] });
      }
      if (core19) {
        if (d === 0) confirm(`${x.partyCable.split(" · ")[0]} ${x.po}: 7-wire core for day 0 on ${m} must already be made on ${core19}`);
        else job(d - 1, core19, x, q, 0, "core km", { core: `${c.size} sq mm – 7-wire core`, feed: "Aluminium wire drawn on WD14", job: `7-wire core for ${m}`, mats: { list: [], text: "–" }, jobSpec: "7-wire core", feeds: drawn(core19, d - 1, c.cond) });
      }
    }

    // Step 2 – ACSR, per machine in sequence, wound straight on finished-goods drums.
    for (const a of r.acsr.toSorted((p, q) => p.seq - q.seq)) {
      const x = acsrs.find((y) => y.po === a.order);
      const c = x?.cores[0];
      if (!x || !c || c.condBal <= done0) continue;
      const q = Math.min(c.condBal, left(a.machine) * a.rate);
      if (q <= L.minQty) continue;
      c.condBal -= q;
      const drum = drumOf.get(x.po);
      if (!drum) {
        confirm(`${x.partyCable.split(" · ")[0]} ${x.po}: ${notFoundDrum}`);
        drumMissing.push({ machine: a.machine, prodOrder: x.po });
      }
      const drumNote = drum ? `Drums: needs ${Math.ceil(q / drum.drumKm - 1e-9)} drums of ${drum.drumCode} · ${drum.drumSize} (${Math.round(drum.drumKm * 1000).toLocaleString("en-US")} m) from the yard that day – run only if assembled the day before` : notFoundDrum;
      job(d, a.machine, x, q, a.rate, "km", { line: c.cond, feed: machineOf.get(a.machine)?.feedText ?? "", job: x.cableText, status: "drum", drumNote,
        feeds: [drawn(a.machine, d, c.cond)[1], { item: "steel wire", source: "RM_STORE" }, ...(drum ? [{ item: "FG drum", source: "DRUM_YARD" as const, firstDay: "Assemble D-1", drumCode: drum.drumCode, drumName: drum.drumSize, drumMetres: Math.round(drum.drumKm * 1000) }] : [])] });
    }

    // Step 3 – HT conductor, in the HT sequence, kept at most htConductorAheadCap ahead of Sioplas 4.
    if (htRoute) for (const x of hts) {
      const c = x.cores[0];
      if (!c || c.condBal <= done0) continue;
      const q = Math.min(c.condBal, left(htRoute.machine) * htRoute.rate, L.htConductorAheadCap - sum(hts, (y) => sum(y.cores, (cc) => cc.condStock.all)));
      if (q <= L.minQty) continue;
      c.condBal -= q;
      job(d, htRoute.machine, x, q, htRoute.rate, "core km", { line: c.cond, core: `${c.size} sq mm – HT conductor`, feed: "Aluminium rod from store, drawn on WD14", job: "HT conductor", into: c.condStock, feeds: drawn(htRoute.machine, d, c.cond) });
    }

    // Step 4 – Sioplas 4 (then Boiler 7 next day), in the HT sequence; a halt day at each kV change.
    {
      const s4 = r.insulationRoute["Sioplas 4"];
      for (const x of hts) {
        const c = x.cores[0];
        if (!c || c.insBal <= done0) continue;
        if (lastKv.kv !== null && lastKv.kv !== x.kv && lastKv.haltLeft === 0) {
          if (left("Sioplas 4") < 1 - 1e-9) break; // the machine ran today: the halt day is the next one
          lastKv.haltLeft = s4.haltDaysAtKvChange;
          if (!lastKv.haltLeft) lastKv.kv = x.kv;
        }
        if (lastKv.haltLeft > 0) {
          // 27-Nov-26: an off day with a note, not a 0-quantity job line; not a working day.
          halts.push({ machine: "Sioplas 4", day: addDays(d0, d), note: "Changeover halt", detail: `${lastKv.kv} kV → ${x.kv} kV (1-day halt at each 33/11 kV change, MD 20-Nov)` });
          used.set("Sioplas 4", 1);
          if (--lastKv.haltLeft === 0) lastKv.kv = x.kv;
          break;
        }
        const rate = s4.rateByKv[String(x.kv)];
        if (!rate) {
          confirm(`Sioplas 4: no rate for ${x.kv} kV in the rules – MD to set`);
          break;
        }
        const q = Math.min(c.insBal, left("Sioplas 4") * rate, c.condStock.now);
        if (q <= L.minQty) break; // the sequence waits for its conductor
        c.insBal -= q;
        lastKv.kv = x.kv;
        const used4 = c.condStock.take(q);
        job(d, "Sioplas 4", x, q, rate, "core km", { line: c.ins, core: `${c.size} sq mm – ${x.kv} kV core`, feed: feed("HT conductor", c.condStock, used4, "core km"), job: "HT insulation", feeds: [feedOf("HT conductor", used4, "core km")] });
        boilerNext.push({ x, q, madeOn: d, time: q / rate });
        if (c.insBal > done0) break;
      }
    }

    // Step 5 – insulation, Extruder 22 then Extruder 35, one compound per machine per day.
    for (const m of ["Extruder 22", "Extruder 35"]) {
      const cands = lt
        .filter((x) => x.insMachine === m && ahead(x) <= L.layingAheadStopInsulationKm)
        .flatMap((x) => x.cores.filter((c) => c.ins && c.insBal > done0).map((c) => ({ x, c, cls: (c.size >= clsB ? "b" : "s") as "b" | "s", comp: compound(c.ins) })))
        .filter(({ c }) => Math.min(c.insBal, c.condStock.now) > done0)
        .filter(({ cls }) => sum(lt, (y) => sum(y.cores.filter((cc) => (cc.size >= clsB ? "b" : "s") === cls), (cc) => cc.insStock.all)) < (L.insulatedClassCap?.[cls] ?? Infinity))
        .filter(({ c, cls }) => c.insStock.all < c.share * L.insulatedOwnCapCoresTimes[cls])
        .sort((a, b) => a.x.lotRun - b.x.lotRun || a.c.insStock.all / a.c.share - b.c.insStock.all / b.c.share);
      if (!cands.length) continue;
      const camp = campaign.get(m) ?? { compound: null, days: 0 };
      const work = (name: string) => sum(cands.filter((k) => k.comp.name === name), (k) => Math.min(k.c.insBal, k.c.condStock.now) / insRate(m, k.c.size));
      const switchNow = camp.compound === null || !cands.some((k) => k.comp.name === camp.compound) || work(camp.compound) < L.compoundMinDayWork || (cands[0].comp.name !== camp.compound && camp.days >= L.compoundMaxDaysBeforeSwitch);
      if (switchNow && cands[0].comp.name !== camp.compound) Object.assign(camp, { compound: cands[0].comp.name, days: 0 });
      let ran = false;
      for (const { x, c, cls, comp } of cands.filter((k) => k.comp.name === camp.compound)) {
        const rate = insRate(m, c.size);
        const classStock = sum(lt, (y) => sum(y.cores.filter((cc) => (cc.size >= clsB ? "b" : "s") === cls), (cc) => cc.insStock.all));
        const q = Math.min(c.insBal, c.condStock.now, left(m) * rate, (L.insulatedClassCap?.[cls] ?? Infinity) - classStock, c.share * L.insulatedOwnCapCoresTimes[cls] - c.insStock.all, tonRoom(m, comp));
        if (q <= L.minQty) continue;
        c.insBal -= q;
        tonUse(m, comp, q);
        ran = true;
        const usedC = c.condStock.take(q);
        job(d, m, x, q, rate, "core km", { line: c.ins, core: sizeCore(c), feed: feed("conductor", c.condStock, usedC, "core km"), job: comp.name, into: c.insStock, feeds: [feedOf("conductor", usedC, "core km")] });
      }
      if (ran) camp.days++;
      campaign.set(m, camp);
    }

    // Step 6 – laying, Laying 5 and Laying 7.
    for (const m of ["Laying 5", "Laying 7"]) {
      const mine = lt.filter((x) => x.layMachine === m);
      for (const x of mine) {
        if (!x.laying || x.laying.bal <= L.minStageQty) continue;
        const cores = x.cores.filter((c) => c.ins && c.share > 0);
        const can = cores.length ? Math.min(...cores.map((c) => c.insStock.now / c.share)) : 0;
        const lr = r.layingRoute;
        const rate = m === "Laying 7" ? lr["Laying 7"].rate : Math.max(...x.cores.map((c) => c.size)) >= 300 ? lr["Laying 5"].ratesKmPerDay.size300 : x.big ? lr["Laying 5"].ratesKmPerDay.big : lr["Laying 5"].ratesKmPerDay.small;
        const wip = sum(mine, (y) => y.laid.all + y.innerS.all);
        const q = Math.min(x.laying.bal, can, left(m) * rate, (lr.wipCapKm ?? Infinity) - wip);
        if (q <= L.minStageQty) continue;
        x.laying.bal -= q;
        const what = (c: Core) => `insulated core${cores.length > 1 ? (c.half ? " (half core)" : " (full core)") : ""}`;
        const usedL = cores.map((c) => [c, c.insStock.take(q * c.share)] as const);
        const feeds = usedL.map(([c, u]) => feed(what(c), c.insStock, u, "core km"));
        job(d, m, x, q, rate, "km", { line: x.laying.line, feed: feeds.join(" | "), job: "Laying", into: x.laid, feeds: usedL.map(([c, u]) => feedOf(what(c), u, "core km")) });
      }
    }

    // Step 7 – sheathing: Extruder 51 (its orders), then Extruder 52; inner to the first target, outer, inner to the max.
    for (const m of ["Extruder 51", "Extruder 52"] as const) {
      const sr = r.sheathRoute;
      const mine = lt.filter((x) => x.sheathMachine === m);
      const innerRate = (x: Ord) => (m === "Extruder 51" ? sr[m].innerRate : x.big ? sr[m].innerRate.big : sr[m].innerRate.small);
      const outerRate = (x: Ord) => (m === "Extruder 51" ? sr[m].outerRate : x.big ? sr[m].outerRate.big : sr[m].outerRate.small);
      const inner = (cap: number) => {
        for (const x of mine) {
          if (!x.inner || x.inner.bal <= L.minStageQty || x.laid.now <= L.minStageQty) continue;
          const comp = compound(x.inner.line);
          const q = Math.min(x.inner.bal, x.laid.now, left(m) * innerRate(x), cap - sum(mine, (y) => y.innerS.all), tonRoom(m, comp));
          if (q <= L.minStageQty) continue;
          x.inner.bal -= q;
          tonUse(m, comp, q);
          const usedI = x.laid.take(q);
          job(d, m, x, q, innerRate(x), "km", { line: x.inner.line, core: "INNER sheath", feed: feed("laid cable", x.laid, usedI, "km"), job: `Inner sheath (${comp.name})`, into: x.innerS, feeds: [feedOf("laid cable", usedI, "km")] });
        }
      };
      inner(innerTargets(sr.innerStockTargetKm).first);
      for (const x of mine) {
        if (!x.finish || x.finish.bal <= L.minStageQty || x.armoured.now <= L.minStageQty) continue;
        const comp = compound(x.finish.line);
        const q = Math.min(x.finish.bal, x.armoured.now, left(m) * outerRate(x), tonRoom(m, comp));
        if (q <= L.minStageQty) continue;
        x.finish.bal -= q;
        tonUse(m, comp, q);
        const usedO = x.armoured.take(q);
        job(d, m, x, q, outerRate(x), "km", { line: x.finish.line, core: "OUTER sheath", feed: feed("armoured cable", x.armoured, usedO, "km"), job: `Outer sheath (${comp.name})`, feeds: [feedOf("armoured cable", usedO, "km")] });
      }
      inner(innerTargets(sr.innerStockTargetKm).max);
    }

    // Step 8 – armouring, current armour first.
    {
      const m = String((r.armouring as { machine?: string }).machine ?? "Armouring 5");
      const cands = lt.filter((x) => x.arm && x.arm.bal > L.minStageQty && x.innerS.now > L.minStageQty).map((x) => ({ x, armour: armourOf(x.arm!.line) }));
      cands.sort((a, b) => Number(a.armour !== lastArmour) - Number(b.armour !== lastArmour) || a.x.lotRun - b.x.lotRun);
      for (const { x, armour } of cands) {
        const rate = x.big ? r.armouring.rate.big : r.armouring.rate.small;
        const q = Math.min(x.arm!.bal, x.innerS.now, left(m) * rate);
        if (q <= L.minStageQty) continue;
        x.arm!.bal -= q;
        const change = lastArmour !== null && lastArmour !== armour ? " – strip change" : "";
        lastArmour = armour;
        const usedA = x.innerS.take(q);
        job(d, m, x, q, rate, "km", { line: x.arm!.line, feed: feed("inner-sheathed cable", x.innerS, usedA, "km"), job: armour + change, into: x.armoured, jobSpec: armour, change: !!change, feeds: [feedOf("inner-sheathed cable", usedA, "km")] });
      }
    }

    // Step 9 – the day's production joins the stock, usable from the next day.
    for (const [stock, piece] of made) {
      stock.pieces.push(piece);
      stock.incoming = 0;
    }
  }

  // 27-Nov-26 (change 2): WD14 / WD17 lines, day shift only. A WD machine runs on each day a machine it feeds
  // (R1 workDaysFrom) runs; its quantity is the rod those jobs need. The rod stays in the jobs' own materials, so the
  // raw-material totals do not count it twice.
  for (const w of r.machines.filter((m) => m.workDaysFrom?.length)) {
    for (const [d, fed] of Map.groupBy(rows.filter((x) => x.qty > 0 && w.workDaysFrom!.includes(x.machine)), (x) => x.d)) {
      const rod = new Map<string, number>();
      for (const x of fed) for (const m of x.materials ?? []) if (/\bROD\b/i.test(m.material)) rod.set(m.material, (rod.get(m.material) ?? 0) + m.kg);
      const fedBy = [...new Set(fed.map((x) => x.machine))].join(", ");
      rows.push({
        d, version: "", rowNo: 0, day: addDays(d0, d), process: group(w.machine), machine: w.machine, prodOrder: [...new Set(fed.map((x) => x.prodOrder))].join(", "), mc: "",
        partyCable: `Aluminium wire for ${fedBy}`, lot: "–", qty: +sum([...rod.values()], (k) => k).toFixed(2), unit: "kg rod", sizeCore: "–",
        material: rod.size ? [...rod].map(([m, k]) => `${m} ${kgText(k)} kg`).join(" · ") : "Rod – BOM to add", feed: w.feedText ?? "Aluminium rod from store", feedStatus: "ok",
        job: "Wire drawing (day shift)", drumNote: null, materials: [], timeUsed: 0, customer: "–", cable: `Wire for ${fedBy}`, jobSpec: "Wire drawing", change: false,
        feeds: [...rod.keys()].map((m) => ({ item: m, source: "RM_STORE" as const })),
      });
    }
  }

  // Blanks found while building (3, CardToConfirm).
  const noMen = r.machines.filter((m) => !t.men.some((x) => x.machine === m.s4Name && x.menPerShift !== null)).map((m) => m.machine);
  if (noMen.length) confirm(`Men per shift blank in “KHG Machines to Run Daily” for ${noMen.join(", ")} – MD to fill.`);

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- d is only the sort key; the stored row has no such column
  const out = rows.toSorted((a, b) => a.d - b.d).map(({ d, ...row }, i) => ({ ...row, rowNo: i + 1 }));
  const work = out.filter((x) => x.qty > 0);
  const timeOf = (m: string) => sum(out.filter((x) => x.machine === m), (x) => x.timeUsed ?? 0);
  const bottleneck = work.length ? r.cardFormat.bottleneckCandidates.toSorted((a, b) => timeOf(b) - timeOf(a))[0] : null;
  return { rows: out, notPlanned, toConfirm, periodEnd: work.length ? work.map((x) => x.day).sort().at(-1)! : null, bottleneck, notPlanned5, bomMissing, drumMissing, halts, doubtful };
}
