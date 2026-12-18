// Part 2 of Deepak's 01-Dec-26 brief: tests today's planner against the issued Production Card No. 2 (data 28-Nov-26 18:25).
// Reads the sheets and the SFG Data API (no database writes) and plans from 28 Nov with the rules in force.
//  - Orders untouched since 18:25 (no manual PD/Done edit, no Entry Dashboard production after it): today's figures.
//  - Affected orders: today's figures are not used; each stage balance is Card No. 2's own planned quantity.
// Then compares the plan with Card No. 2 line by line and writes the findings as JSON for the reply.
//
//   node scripts/card-no2-compare.ts <out.json>
import { writeFileSync } from "node:fs";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../lib/generated/prisma/client.ts";
import { readSfg, withClone, type Clone } from "../lib/cards/clone.ts";
import { planCard1 } from "../lib/cards/plan.ts";
import { latestRules } from "../lib/cards/rules.ts";
import { parseSources, readSources, type Tables } from "../lib/cards/sources.ts";
import { planRows } from "./import-card-no2.ts";

try {
  process.loadEnvFile(".env");
} catch {}

const CUT_INPUT = "2026-11-28T18:25"; // input_api.updated_at, plant time
const CUT_ED = "2026-11-28 18:25"; // ed-prod sums "last", plant time
const MAIN = ["CONDUCTOR", "INSULATION", "LAYING", "INNER", "ARMOURING", "FINISH"];
const text = (v: unknown) => String(v ?? "").trim();
const r2 = (n: number) => Math.round(n * 100) / 100;

type Line = Tables["lines"][number];
type CardRow = ReturnType<typeof planRows>[number];

/** Stage of a Card No. 2 job line (its machine group and job text); null = no balance of its own (curing). */
function stageOfJob(c: CardRow): string | null {
  if (c.process === "Curing") return null;
  if (/Skip|Multistrand|Buncher/.test(c.process)) return "CONDUCTOR";
  if (c.process === "Sioplas" || /^Insulation/.test(c.job)) return "INSULATION";
  if (/^Inner sheath/.test(c.job)) return "INNER";
  if (/^Outer sheath/.test(c.job)) return "FINISH";
  if (c.process === "Laying") return "LAYING";
  if (c.process === "Armouring") return "ARMOURING";
  throw new Error(`Stage of ${c.machine} ${c.job}?`);
}
/** The order line a Card No. 2 job line draws on: same stage; by conductor size when the stage has more than one line. */
function lineOfJob(c: CardRow, lines: Line[]): Line | undefined {
  const stage = stageOfJob(c);
  const ls = lines.filter((l) => l.stage === stage);
  if (ls.length <= 1) return ls[0];
  const size = /(\d+) sq mm/.exec(`${c.job} ${c.sizeCore}`)?.[1];
  return ls.find((l) => size && new RegExp(`\\b${size} SQ`, "i").test(l.sfgItem)) ?? ls[0];
}

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error("Usage: node scripts/card-no2-compare.ts <out.json>");
  const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });
  const [grids, clone, rules, dbOrders] = await Promise.all([readSources(), readSfg(), latestRules(db), db.kgpOrder.findMany({ select: { prodOrder: true } })]);
  await db.$disconnect();
  if (!clone) throw new Error("SFG Data API not readable");
  const sheet = parseSources(grids);
  const clubOrders = new Set([...sheet.orders, ...dbOrders].map((o) => o.prodOrder));
  const now = withClone(sheet, clone, clubOrders);
  const card = planRows();
  const cardOrders = new Set(card.map((c) => c.prodOrder));

  // ── who changed since 18:25: manual PD/Done edits and Entry Dashboard production, per line key ──
  const orderOf = (lk: string) => lk.split("||")[0];
  const edits = clone.inputs.filter((r) => text(r.updated_at) > CUT_INPUT).map((r) => ({ lk: text(r.line_id), at: text(r.updated_at).replace("T", " ").slice(0, 16), by: text(r.updated_by), done: text(r.done), pd: text(r.prod_done) }));
  const ed = (clone.ed.sums as { lk: string; qty: unknown; last?: string }[]).filter((s) => (s.last ?? "") > CUT_ED).map((s) => ({ lk: s.lk, last: s.last!, total: Number(s.qty) }));
  const scope = new Set([...now.lines.map((l) => l.prodOrder), ...cardOrders]);
  const affected = new Set([...edits.map((e) => orderOf(e.lk)), ...ed.map((e) => orderOf(e.lk))].filter((o) => scope.has(o)));
  const unaffected = [...scope].filter((o) => !affected.has(o)).sort();

  // ── affected orders: lines kept even when closed today (inputs and ED zeroed only to keep them), then Card No. 2 balances ──
  const keepClone: Clone = {
    ...clone,
    inputs: clone.inputs.map((r) => (affected.has(orderOf(text(r.line_id))) ? { ...r, done: "0", prod_done: "0" } : r)),
    ed: { ...clone.ed, sums: clone.ed.sums.filter((s) => !affected.has(orderOf(s.lk))) },
  };
  const kept = withClone(sheet, keepClone, clubOrders);
  const nowBy = new Map(now.lines.map((l) => [`${l.prodOrder}|${l.stage}|${l.sfgCode}`, l]));
  const cardBal = new Map<string, number>();
  const affectedLines = kept.lines.filter((l) => affected.has(l.prodOrder));
  for (const c of card.filter((c) => affected.has(c.prodOrder))) {
    if (!stageOfJob(c)) continue;
    const l = lineOfJob(c, affectedLines.filter((x) => x.prodOrder === c.prodOrder));
    if (!l) throw new Error(`No order line for ${c.prodOrder} ${c.machine} ${c.job}`);
    const k = `${l.prodOrder}|${l.stage}|${l.sfgCode}`;
    cardBal.set(k, (cardBal.get(k) ?? 0) + c.qty);
  }
  const lines28 = [
    ...now.lines.filter((l) => !affected.has(l.prodOrder)),
    ...affectedLines.map((l) => {
      const k = `${l.prodOrder}|${l.stage}|${l.sfgCode}`;
      const today = nowBy.get(k);
      // Card No. 2 runs to its last planned job, so a main stage it does not plan for an order it plans had nothing left.
      const balance = cardBal.has(k) ? cardBal.get(k)! : MAIN.includes(l.stage) && cardOrders.has(l.prodOrder) ? 0 : (today?.balance ?? 0);
      return { ...l, balance, doneQty: l.netQty - balance };
    }),
  ];
  // ERP FG production of an affected order may have passed 99 % since: Card No. 2 planned it, so it is not PPC here.
  const sfgOrders = kept.sfgOrders.map((o) => (affected.has(o.prodOrder) && cardOrders.has(o.prodOrder) ? { ...o, fgDone: 0 } : o));
  const plan = planCard1({ ...kept, lines: lines28, sfgOrders }, "2026-11-28", rules.rules);
  const ours = plan.rows.filter((r) => !/^Wire drawing/.test(r.process) && r.qty > 0);

  // ── line-by-line comparison ──
  const key = (r: { machine: string; day: string; prodOrder: string }) => `${r.machine}|${r.day}|${r.prodOrder}`;
  const compare = (orders: Set<string>) => {
    const a = card.filter((c) => orders.has(c.prodOrder)), b = ours.filter((r) => orders.has(r.prodOrder));
    const used = new Set<number>();
    const rows = a.map((c) => {
      const i = b.findIndex((r, j) => !used.has(j) && key(r) === key(c) && Math.abs(r.qty - c.qty) < 0.006);
      if (i >= 0) return used.add(i), { ...pick(c), result: "same" };
      const j = b.findIndex((r, k) => !used.has(k) && key(r) === key(c));
      if (j >= 0) return used.add(j), { ...pick(c), result: "qty differs", ours: r2(b[j].qty) };
      const m = b.findIndex((r, k) => !used.has(k) && r.prodOrder === c.prodOrder && r.machine === c.machine);
      if (m >= 0) return used.add(m), { ...pick(c), result: "other day", ours: `${b[m].day} ${r2(b[m].qty)}` };
      const o = b.findIndex((r, k) => !used.has(k) && r.prodOrder === c.prodOrder && r.day === c.day && r.process === c.process);
      if (o >= 0) return used.add(o), { ...pick(c), result: "other machine", ours: `${b[o].machine} ${r2(b[o].qty)}` };
      return { ...pick(c), result: "not in our plan" };
    });
    const extra = b.filter((_, j) => !used.has(j)).map((r) => ({ machine: r.machine, day: r.day, prodOrder: r.prodOrder, qty: r2(r.qty), unit: r.unit, job: r.job, result: "only in our plan" }));
    return { rows, extra, same: rows.filter((r) => r.result === "same").length, cardLines: a.length, ourLines: b.length };
  };
  const pick = (c: CardRow) => ({ machine: c.machine, day: c.day, prodOrder: c.prodOrder, qty: c.qty, unit: c.unit, job: c.job });
  const unaffectedCmp = compare(new Set(unaffected));
  const affectedCmp = compare(affected);
  // Machine allocation of the affected orders: machines and planned totals per order and machine.
  const alloc = [...affected].sort().flatMap((o) => {
    const ms = new Set([...card, ...ours].filter((r) => r.prodOrder === o).map((r) => r.machine));
    return [...ms].map((m) => {
      const c = r2(card.filter((r) => r.prodOrder === o && r.machine === m).reduce((s, r) => s + r.qty, 0));
      const u = r2(ours.filter((r) => r.prodOrder === o && r.machine === m).reduce((s, r) => s + r.qty, 0));
      return { prodOrder: o, machine: m, card: c, ours: u, same: Math.abs(c - u) < 0.006 };
    });
  });

  // ── table for the affected orders: Card No. 2 qty vs today's balance per line, and why ──
  const party = (o: string) => card.find((c) => c.prodOrder === o)?.customer ?? now.sfgOrders.find((s) => s.prodOrder === o)?.party ?? "";
  const table = [...affected].sort().flatMap((o) => {
    const ls = affectedLines.filter((l) => l.prodOrder === o && MAIN.includes(l.stage));
    return ls.flatMap((l) => {
      const k = `${o}|${l.stage}|${l.sfgCode}`;
      const lk = (x: string) => x.startsWith(`${o}||`) && x.endsWith(`||${l.sfgCode}`);
      const why = [
        ...edits.filter((e) => lk(e.lk)).map((e) => `manual edit ${e.at} by ${e.by} (now Done ${e.done}, PD ${e.pd})`),
        ...ed.filter((e) => lk(e.lk)).map((e) => `ED production, last entry ${e.last} (ED total now ${r2(e.total)})`),
      ];
      const cardQty = cardBal.get(k) ?? null;
      const today = nowBy.get(k)?.balance ?? 0;
      if (cardQty == null && !why.length) return [];
      return [{ prodOrder: o, party: party(o), stage: l.stage, item: l.sfgItem, card2Qty: cardQty == null ? null : r2(cardQty), currentQty: r2(Math.max(today, 0)), difference: cardQty == null ? null : r2(Math.max(today, 0) - cardQty), reason: why.join("; ") || "(order changed on another line)" }];
    });
  });

  const result = {
    cutOff: "28-Nov-26 18:25 IST", sfgLoad: clone.pulledAt, rulesVersion: rules.version, d0: "2026-11-28",
    orders: { total: scope.size, affected: [...affected].sort(), unaffected }, edits, ed,
    unaffected: unaffectedCmp, affected: affectedCmp, allocation: alloc, table,
    notPlanned: plan.notPlanned, toConfirm: plan.toConfirm, bottleneck: plan.bottleneck, periodEnd: plan.periodEnd,
  };
  writeFileSync(out, JSON.stringify(result, null, 1));
  console.log(`orders ${scope.size}: affected ${affected.size}, unaffected ${unaffected.length}`);
  console.log(`unaffected: Card No. 2 lines ${unaffectedCmp.cardLines}, ours ${unaffectedCmp.ourLines}, same ${unaffectedCmp.same}, only ours ${unaffectedCmp.extra.length}`);
  console.log(`affected:   Card No. 2 lines ${affectedCmp.cardLines}, ours ${affectedCmp.ourLines}, same ${affectedCmp.same}, only ours ${affectedCmp.extra.length}`);
  console.log(`allocation rows ${alloc.length}, same total on machine ${alloc.filter((a) => a.same).length}; bottleneck ${plan.bottleneck}; period end ${plan.periodEnd}`);
}

await main();
