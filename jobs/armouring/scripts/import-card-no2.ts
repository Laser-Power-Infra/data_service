// Imports Production Card No. 2 – issued by management, data as of 28-Nov-26 18:25 IST – as a read-only card version.
// Source: docs/30th nov/card_no2_snapshot.json, typed from the issued PDFs (Drive folder 1snIn9X70MSXoLQ3nkZDXr2hnCwWrIJ6d)
// and checked line by line against them. No figure is changed; fields the PDFs do not print are only derived from
// printed text (feed source, FG drum line), never from today's data.
//
//   node scripts/import-card-no2.ts --db=test|app            checks against the acceptance totals only
//   node scripts/import-card-no2.ts --db=app --apply         also stores it (once: refuses if Card No. 2 exists)
import { readFileSync } from "node:fs";
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../lib/generated/prisma/client.ts";
import { latestRules } from "../lib/cards/rules.ts";
import type { Feed } from "../lib/cards/sheet.ts";
import type { Frozen } from "../lib/cards/v5/data.ts";
import { loadR2, r2ToJson } from "../lib/cards/v5/rules.ts";

try {
  process.loadEnvFile(".env");
} catch {}

export const IMPORTED_BY = "Imported: issued Production Card No. 2 (Drive 1snIn9X70MSXoLQ3nkZDXr2hnCwWrIJ6d)";
const NOTE = "Card No. 2 - imported from the issued card, data as of 28-Nov-26 18:25 IST. Read-only.";

type Mat = { material: string; kg: number };
type SnapJob = { date: string; prodOrder: string; mc: string | null; party: string | null; cable: string | null; job: string; core: string; lot: string; qty: number | string; unit: string | null; material?: string; materialKg?: number | null; materials?: Mat[]; feed: string; changeHere: string | null };
type SnapMachine = { machine: string; group: string; menPerShift: number; workingDays: string; planned: string; jobs: SnapJob[]; actions: { item: string; action: string; byWhen: string }[] };
const snap = JSON.parse(readFileSync("docs/30th nov/card_no2_snapshot.json", "utf8"));
const machines: SnapMachine[] = ["4", "5", "6", "7", "8"].flatMap((p) => snap.parts[p].machines);

const MON: Record<string, string> = { Nov: "11", Dec: "12" };
const isoDay = (dd: string, mon: string) => `2026-${MON[mon]}-${dd.padStart(2, "0")}`;

/** Feed source from the printed feed text: "X · In stock", "X · <machine> · dd Mon", "Aluminium wire · WD17", "Sioplas 4 · dd Mon then to Poly Park". */
function feedsOf(text: string): Feed[] {
  const [main, drums] = text.split("\n");
  const out: Feed[] = [];
  let m: RegExpExecArray | null;
  if ((m = /^(.+?) · In stock$/.exec(main))) out.push({ item: m[1], source: "STOCK" });
  else if ((m = /^(Sioplas \d+) · (\d{2}) (Nov|Dec) then to Poly Park$/.exec(main))) out.push({ item: "HT core", source: "MACHINE", fromMachine: m[1], firstDay: isoDay(m[2], m[3]), lastDay: isoDay(m[2], m[3]) });
  else if ((m = /^(.+?) · (.+?) · (\d{2}) (Nov|Dec)$/.exec(main))) out.push({ item: m[1], source: "MACHINE", fromMachine: m[2], firstDay: isoDay(m[3], m[4]), lastDay: isoDay(m[3], m[4]) });
  else if ((m = /^(.+?) · (WD\d+)$/.exec(main))) out.push({ item: m[1], source: "MACHINE", fromMachine: m[2] });
  else throw new Error(`Feed text not understood: ${JSON.stringify(text)}`);
  if (drums) {
    const d = /^FG drums (\d+) × (.+?) \(([\d,]+) m\) · assemble day before$/.exec(drums);
    if (!d) throw new Error(`FG drum text not understood: ${JSON.stringify(drums)}`);
    out.push({ item: "FG drum", source: "DRUM_YARD", drumName: d[2], drumMetres: Number(d[3].replace(/,/g, "")), firstDay: "Assemble D-1" });
  }
  return out;
}

const matsOf = (j: SnapJob): Mat[] => j.materials ?? (j.materialKg != null && j.material && j.material !== "–" ? [{ material: j.material, kg: j.materialKg }] : []);
const kgText = (ms: Mat[]) => ms.map((x) => `${x.material} ${x.kg.toLocaleString("en-US")} kg`).join(" · ") || "–";

/** The 249 job lines as card_plan rows, in run order: day, then the card's machine order, then the order printed that day. */
export function planRows() {
  const order = new Map(machines.map((m, i) => [m.machine, i]));
  const rows = machines.flatMap((m) =>
    m.jobs
      .filter((j) => j.prodOrder && j.prodOrder !== "–")
      .map((j, i) => {
        const mats = matsOf(j);
        const [main, drums] = j.feed.split("\n");
        return {
          sort: [j.date, order.get(m.machine)!, i] as const,
          day: j.date, process: m.group, machine: m.machine, prodOrder: j.prodOrder, mc: j.mc ?? "", partyCable: [j.party, j.cable].filter(Boolean).join(" · "), lot: j.lot,
          qty: Number(j.qty), unit: j.unit ?? "", sizeCore: j.core, material: kgText(mats), feed: main, feedStatus: drums ? "drum" : "ok", job: j.job,
          drumNote: drums ?? null, materials: mats, timeUsed: 0, customer: j.party, cable: j.cable, jobSpec: j.job, change: j.changeHere != null, feeds: feedsOf(j.feed),
        };
      }),
  );
  rows.sort((a, b) => a.sort[0].localeCompare(b.sort[0]) || a.sort[1] - b.sort[1] || a.sort[2] - b.sort[2]);
  return rows.map(({ sort: _sort, ...r }, rowNo) => ({ ...r, rowNo: rowNo + 1 })); // eslint-disable-line @typescript-eslint/no-unused-vars
}

/** Card No. 2 reason labels as codes; the two the rule file lacks are kept with this card's own rule tables. */
const REASON: Record<string, string> = {
  "KGP complete – to Poly Park": "KGP_COMPLETE_TO_PP", "MD decision – dead stock check": "MD_DECISION_DEAD_STOCK", "Supply from free stock": "SUPPLY_FREE_STOCK",
  "Hold – armoured cable not found at plant": "HOLD_ARMOURED_NOT_FOUND", "Curing, then to Poly Park": "CURING_TO_PP", "Cancelled at KGP": "CANCELLED_KGP",
  "Not in any lot": "NOT_IN_LOT", "Not in approved lot": "NOT_IN_APPROVED_LOT",
};
/** Item and qty printed in the Orders cell of the first four rows (positions checked on the PDF, 01-Dec-26). */
const ORDER_DETAIL: Record<string, string> = { "P726Y-00235": "3.5C×300 · 0.9 km", "P126Y-00761, 762, 817": "1C×185 33 kV · 1.7 core km", "P726Y-00203": "3.5C×95 PVC · 0.2 km", "P726Y-00209": "2C×10 · outer 1.0 km" };

function checks(rows: ReturnType<typeof planRows>) {
  const sum = (m: string) => Math.round(rows.filter((r) => r.machine === m).reduce((s, r) => s + r.qty, 0) * 10) / 10;
  const rm = (name: string) => Math.round(rows.flatMap((r) => r.materials).filter((x) => x.material === name).reduce((s, x) => s + x.kg, 0));
  const working = machines.filter((m) => !m.workingDays.startsWith("0 "));
  const got: [string, string | number, string | number][] = [
    ["Machines working / all", `${working.length} of ${machines.length}`, "14 of 19"],
    ["Job lines", rows.length, 249],
    ["Feed in stock", rows.filter((r) => r.feeds.some((f) => f.source === "STOCK")).length, 44],
    ["Feed from previous machine", rows.filter((r) => !r.feeds.some((f) => f.source === "STOCK")).length, 205],
    ["Men per shift working / all", `${working.reduce((s, m) => s + m.menPerShift, 0)} / ${machines.reduce((s, m) => s + m.menPerShift, 0)}`, "41 / 55"],
    ...(
      [["Extruder 22", 170.0], ["Extruder 52", 243.7], ["Skip (12+7)-2", 63.7], ["Skip 8", 148.2], ["Skip 10", 16.0], ["MS-14", 97.0], ["MS-11", 75.7], ["Sioplas 4", 92.3], ["Boiler 7", 92.3], ["Laying 5", 33.0], ["Laying 7", 35.9], ["Armouring 5", 125.3]] as const
    ).map(([m, v]) => [m, sum(m), v] as [string, number, number]),
    ...(
      [["Aluminium Wire Rod", 165686], ["PVC compound 1.60", 41501], ["Steel strip 4×0.80 (IS)", 33754], ["HT XLPE Sioplas (SFG)", 25262], ["LT XLPE (SFG)", 13263], ["HDPE compound (Quad)", 7478]] as const
    ).map(([m, v]) => [`RM ${m} kg`, rm(m), v] as [string, number, number]),
    ["Not planned order groups", snap.parts["1"].notPlanned.length, 8],
    ["To confirm items", snap.parts["1"].toConfirm.length, 7],
  ];
  let bad = 0;
  for (const [k, a, b] of got) {
    // RM totals: Card No. 2 adds unrounded kg, its job lines print whole kg; up to ½ kg per line apart is rounding only.
    const lines = k.startsWith("RM ") ? rows.filter((r) => r.materials.some((x) => `RM ${x.material} kg` === k)).length : 0;
    const ok = String(a) === String(b);
    const rounding = !ok && lines > 0 && Math.abs(Number(a) - Number(b)) <= lines / 2;
    if (!ok && !rounding) bad++;
    console.log(`${ok ? "OK  " : rounding ? "OK~ " : "DIFF"} ${k}: ${a}${ok ? "" : ` (acceptance ${b}${rounding ? `, rounding of ${lines} lines printed in whole kg` : ""})`}`);
  }
  return bad;
}

async function main() {
  const target = process.argv.find((a) => a.startsWith("--db="))?.slice(5);
  const url = target === "test" ? process.env.TEST_DATABASE_URL : target === "app" ? process.env.DATABASE_URL : undefined;
  if (!url) throw new Error("Usage: node scripts/import-card-no2.ts --db=test|app [--apply]");
  const rows = planRows();
  const bad = checks(rows);
  if (bad) throw new Error(`${bad} figure(s) differ from the acceptance totals: nothing stored`);
  if (!process.argv.includes("--apply")) return console.log("Checks only; add --apply to store.");

  const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: url }) });
  try {
    if (await db.cardIssue.findUnique({ where: { cardNo: 2 } })) throw new Error("Card No. 2 already exists: nothing stored");
    // This card's own rule tables: the R2 in force, cut to the 19 machines Card No. 2 lists, with its two extra reasons.
    const r2 = await loadR2(db);
    const names = new Set(machines.map((m) => m.machine));
    const missing = [...names].filter((n) => !r2.machines.some((m) => m.machine === n));
    if (missing.length) throw new Error(`Machines not in the rule tables: ${missing.join(", ")}`);
    const reasons = new Map(r2.reasons).set("HOLD_ARMOURED_NOT_FOUND", "Hold – armoured cable not found at plant").set("CURING_TO_PP", "Curing, then to Poly Park");
    const rules = await latestRules(db);
    const s4 = new Map(rules.rules.machines.map((m) => [m.machine, m.s4Name]));
    const frozen: Frozen = {
      // Card No. 2 asks for its confirmations by 11:00 on 28 Nov.
      r2: r2ToJson({ ...r2, machines: r2.machines.filter((m) => names.has(m.machine)), reasons, label: new Map(r2.label).set("format:actionByTime", "11:00") }),
      men: machines.map((m) => [s4.get(m.machine) ?? m.machine, m.menPerShift]),
      readAt: { sfg: "28-Nov-26 18:25", club: "27-Nov-26 19:15", men: "27-Nov-26 18:06", bom: "27-Nov-26 16:53" },
    };
    const sioplas = machines.find((m) => m.machine === "Sioplas 4")!;
    const halts = sioplas.actions.flatMap((a) => {
      const m = /^Sioplas 4 · (\d{2}) (Nov|Dec)$/.exec(a.item);
      return m && a.action.startsWith("Halt") ? [{ machine: "Sioplas 4", day: isoDay(m[1], m[2]), note: "Halt", detail: a.action.replace(/^Halt · /, "") }] : [];
    });
    const day = (s: string) => new Date(`${s}T00:00:00Z`);
    const issue = await db.$transaction(async (tx) => {
      const issue = await tx.cardIssue.create({
        data: {
          version: "28-Nov-26 / Rev 1", issueDate: day("2026-11-28"), rev: 1, d0: day("2026-11-28"), periodEnd: day("2026-12-16"), cardNo: 2,
          s8PulledAt: "2026-11-28 18:25 IST", issueNote: NOTE, issuedBy: IMPORTED_BY, review: true, rulesVersion: rules.version, bottleneck: "Armouring 5", halts,
          labourProblem: "Not part of the imported Card No. 2 (labour is Part 9, a separate sheet)", drumProblem: "Not part of the imported Card No. 2 (FG drums are on the ACSR job lines)", frozen,
        },
      });
      await tx.cardPlan.createMany({ data: rows.map((r) => ({ ...r, issueId: issue.id, day: day(r.day) })) });
      await tx.card5NotPlanned.createMany({
        data: snap.parts["1"].notPlanned.map((n: { customer: string; orders: string; lot: string; reasonCode: string }, seq: number) => ({
          issueId: issue.id, seq, customer: n.customer, orders: ORDER_DETAIL[n.orders] ? `${n.orders} · ${ORDER_DETAIL[n.orders]}` : n.orders, lot: n.lot, reasonCode: REASON[n.reasonCode] ?? null, crQty: null, sfgQty: null,
        })),
      });
      await tx.card5ToConfirm.createMany({
        data: snap.parts["1"].toConfirm.map((t: { no: number; machineOrOrder: string; item: string; field: string; valueUsed: string; who: string }) => ({ issueId: issue.id, seq: t.no, machine: t.machineOrOrder, orderRef: t.item, field: t.field, valueUsed: t.valueUsed, who: t.who })),
      });
      return issue;
    });
    console.log(`Stored Card No. 2 as issue ${issue.id} (${rows.length} job lines)`);
  } finally {
    await db.$disconnect();
  }
}

if (import.meta.main) await main();
