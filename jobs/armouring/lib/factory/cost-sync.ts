// The stage cost run, after the order lines and BOMs are copied: (1) the FIFO ledger of every RM / consumable used in
// this plant's BOMs, from the ERP's opening stock and stock movements; (2) the RM cost of every stage that has started,
// fixed at the FIFO price as on its start day. A fixed stage is never priced again.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { ERP_TABLE, readTable } from "../dhulagori/source.ts";
import { ledger, stagePerUnit, type Layer, type Out } from "./fifo.ts";

type Row = Record<string, string | null>;
const OPENING_TABLE = "oracle_b7535c84"; // Oracle: STK_OPENING_FY
const t = (v: unknown) => String(v ?? "").trim();
const day = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);
const pos = (v: unknown) => Number(String(v ?? "").replace(/,/g, "")) > 0;

export async function syncRmLedger(db: PrismaClient, read: (table: string) => Promise<Row[]> = readTable) {
  const [chain, nonChain] = await Promise.all([db.bomLine.findMany({ select: { materialCode: true }, distinct: ["materialCode"] }), db.nonChainBomLine.findMany({ select: { materialCode: true }, distinct: ["materialCode"] })]);
  const items = new Set([...chain, ...nonChain].map((b) => b.materialCode));
  const [opening, movements] = await Promise.all([read(OPENING_TABLE), read(ERP_TABLE)]);
  if (!opening.length || !movements.length) throw new Error("Stock tables came back empty; the old FIFO ledger is kept");
  const first = movements.map((m) => t(m.TXN_DAY)).filter(Boolean).sort()[0];
  const y = Number(first.slice(0, 4)) - (Number(first.slice(5, 7)) < 4 ? 1 : 0);
  const { layers, outs } = ledger(items, opening as never, movements as never, new Date(Date.UTC(y, 3, 1)));
  const layerRows = [...layers].flatMap(([itemCode, ls]) => ls.map((l, seq) => ({ itemCode, seq, day: l.day, qty: l.qty, value: l.value })));
  const outRows = [...outs].flatMap(([itemCode, os]) => os.map((o) => ({ itemCode, day: o.day, qty: o.qty })));
  await db.$transaction(async (tx) => {
    await tx.rmLayer.deleteMany({});
    await tx.rmOut.deleteMany({});
    for (let i = 0; i < layerRows.length; i += 5000) await tx.rmLayer.createMany({ data: layerRows.slice(i, i + 5000) });
    for (let i = 0; i < outRows.length; i += 5000) await tx.rmOut.createMany({ data: outRows.slice(i, i + 5000) });
  }, { timeout: 120_000 });
  return { items: items.size, priced: layers.size, layers: layerRows.length, outDays: outRows.length };
}

export async function loadLedger(db: PrismaClient) {
  const [ls, os] = await Promise.all([db.rmLayer.findMany({ orderBy: [{ itemCode: "asc" }, { seq: "asc" }] }), db.rmOut.findMany({ orderBy: [{ itemCode: "asc" }, { day: "asc" }] })]);
  const layers = new Map<string, Layer[]>(), outs = new Map<string, Out[]>();
  for (const l of ls) layers.set(l.itemCode, [...(layers.get(l.itemCode) ?? []), { day: l.day, qty: l.qty, value: l.value }]);
  for (const o of os) outs.set(o.itemCode, [...(outs.get(o.itemCode) ?? []), { day: o.day, qty: o.qty }]);
  return { layers, outs };
}

/** Line commitments (input_api): line id = order || MC || BOM || SFG item. */
export async function syncStageCosts(db: PrismaClient, read: (table: string) => Promise<Row[]> = readTable, now = new Date()) {
  const [lines, fixed, inputs] = await Promise.all([
    db.kgpOrderLine.findMany({ where: { doneQty: { gt: 0 } } }),
    db.stageCost.findMany({ select: { prodOrder: true, sfgCode: true } }),
    read("input_api"),
  ]);
  const have = new Set(fixed.map((f) => `${f.prodOrder}|${f.sfgCode}`));
  const todo = lines.filter((l) => !have.has(`${l.prodOrder}|${l.sfgCode}`));
  if (!todo.length) return { fixed: 0, open: 0 };
  const orders = [...new Set(todo.map((l) => l.prodOrder))];
  const changes = await db.sfgInputChange.findMany({ where: { OR: orders.map((o) => ({ lineId: { startsWith: `${o}||` } })) }, orderBy: { seenAt: "asc" } });
  const firstDone = new Map<string, Date>();
  for (const c of changes) {
    if (!pos(c.newPd) || pos(c.oldPd)) continue;
    const p = c.lineId.split("||"), k = `${p[0]}|${p[3]}`;
    const at = c.updatedAt && /^\d{4}-\d{2}-\d{2}/.test(c.updatedAt) ? day(c.updatedAt) : day(c.seenAt.toISOString());
    if (!firstDone.has(k) || at < firstDone.get(k)!) firstDone.set(k, at);
  }
  const commit = new Map<string, Date>();
  for (const r of inputs) {
    const p = t(r.line_id).split("||"), s = t(r.commit_start);
    if (p.length === 4 && /^\d{4}-\d{2}-\d{2}/.test(s)) {
      const k = `${p[0]}|${p[3]}`;
      if (!commit.has(k) || day(s) < commit.get(k)!) commit.set(k, day(s));
    }
  }
  const today = day(new Date(now.getTime() + 5.5 * 3_600_000).toISOString()); // plant day
  const boms = await db.bomLine.findMany({ where: { sfgBom: { in: [...new Set(todo.map((l) => l.sfgBom).filter((b): b is string => !!b))] } } });
  const { layers, outs } = await loadLedger(db);
  // Fixed only with a real start day: the first time its done quantity went above zero, else its commitment start.
  // A stage with neither stays provisional (priced as on today) rather than be fixed at a wrong day's price.
  const dated = todo.flatMap((l) => {
    const k = `${l.prodOrder}|${l.sfgCode}`;
    if (firstDone.has(k)) return [{ l, startedOn: firstDone.get(k)!, startedFrom: "done_change" }];
    if (commit.has(k) && commit.get(k)! <= today) return [{ l, startedOn: commit.get(k)!, startedFrom: "commitment" }];
    return [];
  });
  const rows = dated.map(({ l, startedOn, startedFrom }) => {
    const bom = boms.filter((b) => b.sfgBom === l.sfgBom).map((b) => ({ materialCode: b.materialCode, material: b.material, qty: b.kgPerKm }));
    const { perUnit, materials } = stagePerUnit(bom, l.netQty, startedOn, layers, outs);
    return { prodOrder: l.prodOrder, sfgCode: l.sfgCode, stage: l.stage, sfgBom: l.sfgBom, startedOn, startedFrom, perUnit, materials };
  });
  await db.stageCost.createMany({ data: rows, skipDuplicates: true });
  return { fixed: rows.length, open: todo.length - rows.length };
}
