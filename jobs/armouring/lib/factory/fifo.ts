// FIFO pricing of raw materials and consumables (the user's costing rule, 7-Dec-26): what a stage uses is priced at the
// stock it consumes, first in first out, as on the day the stage's production started.
//
// Per item: layers = opening stock then receipts in date order; outs = quantities that left the stock per day. On day D
// the stock already used up is every out before D; a stage needing q units takes the next q units of the layers from
// there. Past the last layer, the last layer's rate stands (stock booked before its receipt).

export type Layer = { day: Date; qty: number; value: number };
export type Out = { day: Date; qty: number };
export type FifoPrice = { rate: number | null; layers: number; short: boolean };

/** Rate per unit of `qty` units consumed on `day` (outs before that day used up first). Null with no layer at all. */
export function fifoRate(layers: Layer[], outs: Out[], day: Date, qty: number): FifoPrice {
  const ls = layers.filter((l) => l.qty > 0 && l.day <= day);
  if (!ls.length) return { rate: null, layers: 0, short: true };
  let used = outs.filter((o) => o.day < day).reduce((a, o) => a + o.qty, 0);
  let need = Math.max(qty, 1e-9), value = 0, took = 0, count = 0;
  for (const l of ls) {
    const left = l.qty - Math.min(used, l.qty);
    used = Math.max(0, used - l.qty);
    if (left <= 0) continue;
    const take = Math.min(left, need);
    value += (take * l.value) / l.qty;
    took += take;
    need -= take;
    count++;
    if (need <= 1e-9) break;
  }
  const last = ls[ls.length - 1];
  if (need > 1e-9) {
    value += (need * last.value) / last.qty;
    took += need;
  }
  return { rate: took > 0 ? value / took : null, layers: Math.max(count, 1), short: need > 1e-9 };
}

type Movement = { ITEM_CODE: string | null; TXN_DAY: string | null; TNATURE: string | null; RECD: string | null; ISSUED: string | null; RECD_VAL: string | null };
type Opening = { ITEM_CODE: string | null; OPEN_QTY: string | null; OPEN_VAL: string | null };

/** Receipts that bring stock in from outside the item's own flow; outflows that take it out. Godown and machine moves (ISTI, M2M) are neither. */
export const IN = new Set(["GRNI", "PROD", "ILTR", "RETI", "SRET", "ADJI"]);
export const OUT = new Set(["PROD", "ILTI", "SALE", "ISSI", "PRET"]);

const n = (v: unknown) => {
  const x = Number(String(v ?? "").replace(/,/g, ""));
  return Number.isFinite(x) ? x : 0;
};

/** Layers and outs of the given items from the year's opening stock and stock movements. */
export function ledger(items: Set<string>, opening: Opening[], movements: Movement[], fyStart: Date) {
  const layers = new Map<string, Layer[]>(), outs = new Map<string, Map<number, number>>();
  const open = new Map<string, { qty: number; value: number }>();
  for (const o of opening) {
    const c = String(o.ITEM_CODE ?? "").trim();
    if (!items.has(c)) continue;
    const q = n(o.OPEN_QTY), v = n(o.OPEN_VAL);
    if (q <= 0) continue; // a godown below zero adds nothing to the stock left to price
    const was = open.get(c) ?? { qty: 0, value: 0 };
    open.set(c, { qty: was.qty + q, value: was.value + Math.max(v, 0) });
  }
  for (const [c, o] of open) if (o.qty > 0 && o.value > 0) layers.set(c, [{ day: fyStart, qty: o.qty, value: o.value }]);
  const daily = new Map<string, { qty: number; value: number }>();
  for (const m of movements) {
    const c = String(m.ITEM_CODE ?? "").trim(), t = String(m.TNATURE ?? "").trim(), day = String(m.TXN_DAY ?? "").slice(0, 10);
    if (!items.has(c) || !day) continue;
    const recd = n(m.RECD), iss = n(m.ISSUED), val = n(m.RECD_VAL);
    if (IN.has(t) && recd > 0 && val > 0) {
      const k = `${c}|${day}`, was = daily.get(k) ?? { qty: 0, value: 0 };
      daily.set(k, { qty: was.qty + recd, value: was.value + val });
    }
    if (OUT.has(t) && iss > 0) {
      const d = Date.parse(`${day}T00:00:00Z`), per = outs.get(c) ?? new Map<number, number>();
      per.set(d, (per.get(d) ?? 0) + iss);
      outs.set(c, per);
    }
  }
  for (const [k, v] of [...daily].sort(([a], [b]) => a.localeCompare(b))) {
    const [c, day] = k.split("|");
    layers.set(c, [...(layers.get(c) ?? []), { day: new Date(`${day}T00:00:00Z`), qty: v.qty, value: v.value }]);
  }
  return {
    layers,
    outs: new Map([...outs].map(([c, per]) => [c, [...per].sort(([a], [b]) => a - b).map(([d, qty]) => ({ day: new Date(d), qty }))])),
  };
}

export type StageMaterial = { code: string; name: string; qtyPerUnit: number; rate: number | null; amount: number; priced: boolean };

/** RM cost per unit of one stage's SFG: its chain BOM's materials at the FIFO rate as on `day` (quantity = BOM × stage qty). */
export function stagePerUnit(bom: { materialCode: string; material: string; qty: number }[], stageQty: number, day: Date, layers: Map<string, Layer[]>, outs: Map<string, Out[]>) {
  const materials: StageMaterial[] = bom.map((b) => {
    const p = fifoRate(layers.get(b.materialCode) ?? [], outs.get(b.materialCode) ?? [], day, b.qty * Math.max(stageQty, 1));
    return { code: b.materialCode, name: b.material.trim(), qtyPerUnit: b.qty, rate: p.rate === null ? null : Math.round(p.rate * 100) / 100, amount: p.rate === null ? 0 : Math.round(b.qty * p.rate * 100) / 100, priced: p.rate !== null };
  });
  return { perUnit: Math.round(materials.reduce((a, m) => a + m.amount, 0) * 100) / 100, materials };
}
