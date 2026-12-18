// Part 3, Raw material, in the Card No. 3 layout (Production_Card_No3_HTML_Parts_1-8, 08-Dec-26): the Raw Material
// Supply Plan and one Raw Material Requirement Justification per material (and one for the FG drums).
// Printed from what the dashboard stores: need = the issue's plan rows × ERP BOM, stock = the ERP RM balance of the
// issue's source snapshot. Physical count, GRN, consumption, transfers, in transit, material source and the steel lorry
// schedule have no source here: their cells print "to confirm" and the lorry tables are left out with a line saying so.
import { cardTitle } from "../data.ts";
import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { DrumNeedRow, PlanRow } from "../sheet.ts";
import type { Tables } from "../sources.ts";
import { asOf, esc, kg, TO_CONFIRM, type Action } from "./html.ts";
import type { Model } from "./model.ts";
import { addDays } from "../calendar.ts";
import { actionPanel, actionRef, b, C3, chunk, dd, doc, h2, periodText, sub, table, td, tr, type PageHead } from "./no3.ts";

/** Raw material lead days (MD 08-Dec-26): steel arrives 7 days before use; Poly Park material and other short items 4. */
export const LEAD_DAYS = { steel: 7, polyPark: 4, other: 4 } as const;
const STEEL = /^STEEL\b|\bGI\b|GALVANI[SZ]ED/i;
export const leadDays = (r: { material: string }) => (STEEL.test(r.material) ? LEAD_DAYS.steel : LEAD_DAYS.other);

export type SupplyInput = {
  /** "snapshot" = the source snapshot the issue was planned from; "live" = today's rm_stock and bom_lines. */
  from: "snapshot" | "live";
  /** SFG pull the stock is from, as stored ("2026-12-09 14:44 IST"); null = not known. */
  stockAt: string | null;
  /** ERP RM balance (qty for planning) per item code. */
  stock: { itemCode: string; item: string; kg: number }[];
  /** ERP BOM lines: the item code of each material name the plan rows carry. */
  codes: { material: string; itemCode: string }[];
  /** The issue's drum requirement rows (the Drum Requirement card's own data). */
  drums: Pick<DrumNeedRow, "usedOn" | "drumSize" | "drumCode" | "drumsNeeded" | "fromStock" | "toAssemble" | "prodOrder" | "partyCable" | "note">[];
};

type Db = Pick<PrismaClient, "cardIssue" | "sourceSnapshot" | "rmStock" | "bomLine" | "syncRun" | "cardDrumNeed">;

/** Stock and BOM as the issue was planned (its source snapshot); an issue without one reads the live tables. */
export async function loadSupplyInput(db: Db, issueId: number): Promise<SupplyInput> {
  const issue = await db.cardIssue.findUniqueOrThrow({ where: { id: issueId }, select: { snapshotId: true } });
  const [snap, need] = await Promise.all([
    issue.snapshotId ? db.sourceSnapshot.findUnique({ where: { id: issue.snapshotId }, select: { sfgPulledAt: true, data: true } }) : null,
    db.cardDrumNeed.findMany({ where: { issueId }, orderBy: { rowNo: "asc" } }),
  ]);
  const drums = need.map((r) => ({ usedOn: r.usedOn.toISOString().slice(0, 10), drumSize: r.drumSize, drumCode: r.drumCode, drumsNeeded: r.drumsNeeded, fromStock: r.fromStock, toAssemble: r.toAssemble, prodOrder: r.prodOrder, partyCable: r.partyCable, note: r.note }));
  const t = (snap?.data as { tables?: Partial<Pick<Tables, "rm" | "bom">> } | null | undefined)?.tables;
  if (snap && t?.rm?.length && t.bom?.length)
    return { from: "snapshot", stockAt: snap.sfgPulledAt, stock: t.rm.map((r) => ({ itemCode: r.itemCode, item: r.item, kg: r.qtyForPlanning })), codes: t.bom.map((x) => ({ material: x.material, itemCode: x.materialCode })), drums };
  const [rm, bom, run] = await Promise.all([
    db.rmStock.findMany(),
    db.bomLine.findMany({ select: { material: true, materialCode: true } }),
    db.syncRun.findFirst({ where: { ok: true, tab: { in: ["RM_STOCK", "Opening Stock"] } }, orderBy: { at: "desc" } }),
  ]);
  return { from: "live", stockAt: run?.s8PulledAt ?? null, stock: rm.map((r) => ({ itemCode: r.itemCode, item: r.item, kg: r.qtyForPlanning })), codes: bom.map((x) => ({ material: x.material, itemCode: x.materialCode })), drums };
}

/** One job of a material: a machine's run of one order and core. */
type JobLine = { machine: string; prodOrder: string; mc: string; what: string; core: string; qty: number; unit: string; kg: number; first: string; last: string };
export type SupplyRow = {
  material: string;
  /** ERP item codes of the material name (BOM); none = the name is in no BOM line. */
  codes: string[];
  need: number;
  /** ERP balance, summed over the codes; null = no code is in the RM stock list. */
  stock: number | null;
  /** need − stock (a negative balance counts as 0); null = stock not known. */
  short: number | null;
  /** First day the running need passes the stock; null = not short, or stock not known. */
  shortFrom: string | null;
  /** Other plan materials on the same item code: the balance printed is theirs too. */
  sharedWith: string[];
  days: [day: string, kg: number][];
  machines: [machine: string, kg: number][];
  jobs: JobLine[];
};

/** Need, stock and short of every material of the plan, largest need first. */
export function supplyRows(m: Model, input: SupplyInput): SupplyRow[] {
  const by = new Map<string, { days: Map<string, number>; machines: Map<string, number>; jobs: Map<string, JobLine> }>();
  for (const j of m.d.jobs) {
    if (j.qty <= 0) continue;
    for (const { material, kg: k } of j.materials ?? []) {
      const x = by.get(material) ?? by.set(material, { days: new Map(), machines: new Map(), jobs: new Map() }).get(material)!;
      x.days.set(j.day, (x.days.get(j.day) ?? 0) + k);
      x.machines.set(j.machine, (x.machines.get(j.machine) ?? 0) + k);
      const key = [j.machine, j.prodOrder, j.sizeCore, j.jobSpec ?? j.job].join("|");
      const l = x.jobs.get(key) ?? x.jobs.set(key, { machine: j.machine, prodOrder: j.prodOrder, mc: j.mc, what: what(j), core: j.sizeCore, qty: 0, unit: j.unit, kg: 0, first: j.day, last: j.day }).get(key)!;
      l.qty += j.qty;
      l.kg += k;
      if (j.day < l.first) l.first = j.day;
      if (j.day > l.last) l.last = j.day;
    }
  }
  const codesOf = new Map<string, Set<string>>();
  for (const c of input.codes) (codesOf.get(c.material.trim()) ?? codesOf.set(c.material.trim(), new Set()).get(c.material.trim())!).add(c.itemCode);
  const stockBy = new Map(input.stock.map((s) => [s.itemCode, s.kg]));
  return [...by]
    .map(([material, x]) => {
      const codes = [...(codesOf.get(material.trim()) ?? [])];
      const found = codes.filter((c) => stockBy.has(c));
      const stock = found.length ? found.reduce((s, c) => s + stockBy.get(c)!, 0) : null;
      const days = [...x.days].sort((a, b) => a[0].localeCompare(b[0]));
      const need = days.reduce((s, [, k]) => s + k, 0);
      const have = Math.max(0, stock ?? 0);
      let cum = 0;
      // Under half a kg prints as 0, so it is not a shortage.
      const shortFrom = stock == null ? null : (days.find(([, k]) => (cum += k) - have >= 0.5)?.[0] ?? null);
      const machineOrder = [...x.machines.keys()];
      return {
        material, codes, need, stock, shortFrom,
        short: stock == null ? null : shortFrom ? need - have : 0,
        sharedWith: [...by.keys()].filter((o) => o !== material && [...(codesOf.get(o.trim()) ?? [])].some((c) => codes.includes(c))),
        days,
        machines: [...x.machines].sort((a, b) => b[1] - a[1]),
        jobs: [...x.jobs.values()].sort((a, b) => machineOrder.indexOf(a.machine) - machineOrder.indexOf(b.machine)),
      };
    })
    .sort((a, b) => b.need - a.need);
}

const what = (j: PlanRow) => `${[j.customer, j.cable].filter(Boolean).join(" · ") || j.partyCable} / ${j.jobSpec ?? j.job}`;
const tbc = b(TO_CONFIRM, "co");
const num = (n: number | null) => (n == null ? tbc : kg(n));
const dates = (a: string, z: string) => (a === z ? dd(a) : `${dd(a)} – ${dd(z)}`);
const slug = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
/** Label | value rows without a heading row. */
const info = (rows: [string, string][]) => table([{ head: "", w: 29.5 }, { head: "", w: 70.5 }], rows.map(([k, v]) => tr([td(b(k), "", `background:${C3.total}`), td(v)])), "--hh:0pt;--hfs:0pt");
const DENSE = "--va:middle;--fs:7.4pt;--hfs:7.4pt;--ph:3pt;--pv:1.2pt";
/** "10 Dec 17:00": when the plan is to be checked and approved. */
const approveBy = (m: Model) => `${dd(m.d0)} ${m.label("format:rmApproveTime", m.label("format:actionByTime", "08:00"))}`;
const stockOn = (input: SupplyInput) => asOf(input.stockAt) ?? TO_CONFIRM;
/** The stock cell: a negative ERP balance is printed and counted as 0, as on the issued card. */
const stockCell = (r: SupplyRow) => (r.stock == null ? tbc : r.stock < 0 ? `${kg(r.stock)} · ${b("Negative – ERP vs physical", "cr")}` : kg(r.stock));
const shortCell = (r: SupplyRow) => (r.short == null ? tbc : b(kg(r.short), r.short >= 0.5 ? "w7 cr" : ""));

type DrumGroup = { code: string | null; size: string; drums: number; fromStock: number; toAssemble: number; orders: Set<string> };
const drumGroups = (input: SupplyInput) => {
  const by = new Map<string, DrumGroup>();
  for (const r of input.drums) {
    const g = by.get(r.drumCode ?? r.drumSize) ?? by.set(r.drumCode ?? r.drumSize, { code: r.drumCode, size: r.drumSize, drums: 0, fromStock: 0, toAssemble: 0, orders: new Set() }).get(r.drumCode ?? r.drumSize)!;
    g.drums += r.drumsNeeded;
    g.fromStock += r.fromStock;
    g.toAssemble += r.toAssemble;
    g.orders.add(r.prodOrder);
  }
  return [...by.values()].sort((a, b) => b.drums - a.drums);
};

/** The "Raw Material Supply Plan" card: summary of need, stock and short, the short items day by day, FG drums. */
export function renderSupplyPlan(m: Model, input: SupplyInput): string {
  const rows = supplyRows(m, input);
  const supply = m.owner("RM_SUPPLY"), approve = m.owner("RM_APPROVE");
  const sumPages = chunk(rows, 28);

  // Day by day, what the stock does not cover.
  const shortDays: { day: string; r: SupplyRow; kg: number; cum: number }[] = [];
  for (const r of rows) {
    if (!r.shortFrom) continue;
    const have = Math.max(0, r.stock ?? 0);
    let cum = 0;
    for (const [day, k] of r.days) {
      cum += k;
      if (cum - have >= 0.5) shortDays.push({ day, r, kg: Math.min(k, cum - have), cum: cum - have });
    }
  }
  shortDays.sort((a, b) => a.day.localeCompare(b.day) || b.r.need - a.r.need);
  const shortPages = chunk(shortDays, 40);
  const shortPage = sumPages.length + 1;
  const noStock = rows.filter((r) => r.stock == null);

  const actions: Action[] = [
    { item: "Steel lorries", action: `Order · ${m.label("format:rmSteelLorry", TO_CONFIRM)} lorry · short items page ${shortPage}`, who: supply, by: "Arrive-by dates (7 days before use)" },
    { item: "Daily issue", action: "Issue to machine · Raw material card", who: m.owner("RM_ISSUE"), by: "Daily" },
    { item: "Other short items · drums", action: "Arrange · last page", who: supply, by: "Arrive-by dates (4 days before use)" },
    ...(noStock.length ? [{ item: `Stock not in ERP RM stock · ${noStock.length} item(s)`, action: "Confirm stock · rows marked to confirm", who: m.owner("RM_SHORTAGE"), by: approveBy(m) }] : []),
    { item: "Plan", action: "Assess · approve", who: approve, by: approveBy(m) },
  ];

  const basis = (r: SupplyRow) =>
    !r.codes.length
      ? `Not in ERP BOM by this name · ${tbc}`
      : r.stock == null
        ? `Not in ERP RM stock · ${tbc}`
        : `ERP balance ${esc(stockOn(input))}${r.sharedWith.length ? ` · same item code as ${esc(r.sharedWith.join(", "))}` : ""} · physical count, GRN, consumption ${tbc}`;
  const summary = (list: SupplyRow[]) =>
    table(
      [{ head: "Source", w: 10 }, { head: "Material", w: 23 }, { head: "Need kg", w: 8, cls: "r" }, { head: "Stock kg", w: 10, cls: "r" }, { head: "Short kg", w: 8, cls: "r" }, { head: "Short from", w: 7 }, { head: "May be in transit – please check (kg)", w: 11 }, { head: "Stock basis", w: 23 }],
      list.map((r) => {
        const src = [...new Set(r.codes.map((c) => m.label(`rmSource:${c}`)).filter(Boolean))].join(" · ");
        return tr([td(src ? esc(src) : tbc), td(`${b(r.material)}<br>${esc(r.codes.join(" · ")) || tbc}`), td(kg(r.need), "r"), td(stockCell(r), "r"), td(shortCell(r), "r"), td(r.short == null ? tbc : r.shortFrom ? dd(r.shortFrom) : "–"), td(tbc, "", "background:#fff7ed"), td(basis(r))]);
      }),
      "--va:middle;--fs:6.6pt;--hfs:6.6pt;--ph:2.4pt;--pv:1pt;--hh:24pt",
    );
  const shortTable = (list: typeof shortDays) =>
    table(
      [{ head: "Used on", w: 12 }, { head: "Arrive by", w: 14 }, { head: "Item", w: 44 }, { head: "Short that day kg", w: 15, cls: "r" }, { head: "Short so far kg", w: 15, cls: "r" }],
      list.length ? list.map((x) => tr([td(b(dd(x.day))), td(`${b(dd(addDays(x.day, -leadDays(x.r))))} · ${leadDays(x.r)} d`), td(`${esc(x.r.material)} / ${esc(x.r.codes.join(" · "))}`), td(kg(x.kg), "r"), td(kg(x.cum), "r")])) : [tr([`<td colspan="5">Nil</td>`])],
      DENSE,
    );
  const groups = drumGroups(input);
  const drums = `${h2("FG drums – Drum Requirement card of this issue (RMJ FG drums)")}${table(
    [{ head: "Drum code", w: 15 }, { head: "Drum", w: 27 }, { head: "Drums", w: 9, cls: "r" }, { head: "From stock", w: 10, cls: "r" }, { head: "To assemble", w: 11, cls: "r" }, { head: "Wood · bolts · segments", w: 28 }],
    groups.length ? groups.map((g) => tr([td(g.code ? esc(g.code) : tbc), td(esc(g.size)), td(String(g.drums), "r"), td(String(g.fromStock), "r"), td(String(g.toAssemble), "r"), td(`Drum BOM – ${tbc}`)])) : [tr([`<td colspan="6">Nil</td>`])],
    DENSE,
  )}`;
  const notConnected = `${h2("Not printed – source not connected")}${[
    "Steel lorry plan (lorry loads): the supplier of each material and the lorry size are not in the dashboard.",
    "May be in transit: purchase orders, dispatches and GRN are not in the dashboard.",
    "Stock basis (physical count + GRN − consumption ± transfer): only the ERP balance is read.",
  ].map(sub).join("")}`;

  const head: PageHead = {
    orient: "port",
    left: "Raw Material Supply Plan – summary",
    forWho: `Responsible: ${m.owner("RM_RESPONSIBLE")} | ${approve} · Stores`,
    title: "Raw material supply plan",
    sub: `${periodText(m)} · stock = ERP balance ${stockOn(input)} · need = ${cardTitle(m.issue)} × ERP BOM`,
    label: `FOR ACTION – ${supply} · RM store`,
  };
  const other: Partial<PageHead> = { left: "Raw Material Supply Plan – short items", forWho: `Responsible: ${m.owner("RM_RESPONSIBLE")} | RM store`, title: "Short items · FG drums", sub: "Short = need so far − ERP stock, on the day of use · arrive by = used on − lead days: steel 7, Poly Park material 4, other short items 4 (MD 08-Dec-26)", label: `FOR ACTION – ${supply}` };
  return doc(m, `Raw Material Supply Plan · ${cardTitle(m.issue)}`, head, [
    ...sumPages.map((list, i) => `${i ? actionRef(1) : actionPanel(actions)}${summary(list)}`),
    ...shortPages.map((list, i) => ({ head: other, body: `${actionRef(1)}${h2(`Short items – day by day${i ? " (continued)" : ""}`)}${shortTable(list)}${i === shortPages.length - 1 ? drums + notConnected : ""}` })),
  ]);
}

const DRUMS = "FG drums";
/** The justification cards of the issue, largest need first, FG drums last: the name to pass to `renderRmj` and the file key. */
export function rmjList(m: Model, input: SupplyInput): { name: string; key: string }[] {
  const names = [...supplyRows(m, input).map((r) => r.material), ...(input.drums.length ? [DRUMS] : [])];
  return names.map((name, i) => ({ name, key: `RMJ_${String(i + 1).padStart(2, "0")}_${slug(name)}_Card_No${m.issue.cardNo ?? ""}` }));
}

/** One "Raw Material Requirement Justification" card; `material` is a name or key of `rmjList`, "" = the first. */
export function renderRmj(m: Model, input: SupplyInput, material: string): string {
  const list = rmjList(m, input);
  const pick = material ? list.find((x) => x.name === material || x.key === material) : list[0];
  if (!pick) throw new Error(`No requirement justification card for "${material}"`);
  const check = m.owner("RMJ_CHECK"), approve = m.owner("RM_APPROVE"), by = approveBy(m);
  if (pick.name === DRUMS) return renderDrums(m, input, check, approve, by);
  const r = supplyRows(m, input).find((x) => x.material === pick.name)!;
  const name = r.material;
  const actions = actionPanel([
    { item: "Item-wise kg", action: "Check · BOM kg/km · qty", who: check, by },
    ...(r.stock == null ? [{ item: "Stock", action: r.codes.length ? "Not in ERP RM stock · confirm stock" : "Not in ERP BOM by this name · confirm item code", who: m.owner("RM_SHORTAGE"), by }] : []),
    { item: "Requirement", action: "Assess · approve", who: approve, by },
  ]);
  const stock = `${h2(`Stock on ${stockOn(input)} (kg) · ERP balance`)}${table(
    [{ head: "Code", w: 12 }, { head: "Opening basis", w: 12 }, { head: "Opening", w: 10, cls: "r" }, { head: "+ GRN", w: 10, cls: "r" }, { head: "− Consumption", w: 12, cls: "r" }, { head: "± Transfer", w: 10, cls: "r" }, { head: "= Stock (ERP)", w: 12, cls: "r" }, { head: "Need (card)", w: 11, cls: "r" }, { head: "Short", w: 11, cls: "r" }],
    [tr([td(esc(r.codes.join(" · ")) || tbc), td(tbc), td(tbc, "r"), td(tbc, "r"), td(tbc, "r"), td(tbc, "r"), td(stockCell(r), "r"), td(kg(r.need), "r"), td(shortCell(r), "r")])],
    DENSE,
  )}${sub("Opening count, GRN, consumption and transfers: source not connected – only the ERP balance is read.")}<p class="sub">${b("May be in transit – please check (not counted in stock)", "co")} · purchase orders and dispatches not connected – ${tbc}</p>`;
  let cum = 0;
  const dayRows = r.days.map(([day, k]) => {
    cum += k;
    const left = r.stock == null ? null : Math.max(0, r.stock) - cum;
    return tr([td(b(dd(day))), td(kg(k), "r"), td(kg(cum), "r"), td(left == null ? tbc : left <= -0.5 ? b(kg(left), "cr") : kg(Math.max(0, left)), "r")]);
  });
  const dayTable = (list: string[]) => table([{ head: "Date", w: 25 }, { head: "Need kg", w: 25, cls: "r" }, { head: "Need so far kg", w: 25, cls: "r" }, { head: "Stock left kg", w: 25, cls: "r" }], list);
  const machines = `${h2("Machine-wise (kg)")}${table([{ head: "Machine", w: 50 }, { head: "Need kg", w: 50, cls: "r" }], r.machines.map(([mc, k]) => tr([td(b(mc)), td(kg(k), "r")])))}`;
  const more = dayRows.length > 20 ? chunk(dayRows.slice(20), 40) : [];
  // Few days and machines: the machine table fits under the date table on page 1.
  const machinesFirst = !more.length && dayRows.length + r.machines.length <= 22;
  const jobPages = chunk(r.jobs, 20);
  const jobs = (lines: JobLine[]) =>
    table(
      [{ head: "Machine", w: 10 }, { head: "Production order · MC", w: 15 }, { head: "Party · item · job", w: 27 }, { head: "Core", w: 12 }, { head: "Planned qty", w: 10, cls: "r" }, { head: "BOM kg/km", w: 8, cls: "r" }, { head: "kg", w: 8, cls: "r" }, { head: "Dates", w: 10 }],
      lines.map((l) => tr([td(b(l.machine)), td(`${esc(l.prodOrder)}<br>${esc(l.mc)}`), td(esc(l.what)), td(esc(l.core)), td(`${l.qty.toFixed(2)} ${esc(l.unit)}`, "r"), td((l.kg / l.qty).toFixed(1), "r"), td(b(kg(l.kg)), "r"), td(dates(l.first, l.last))])),
      DENSE,
    );
  const orders = new Set(r.jobs.map((l) => l.prodOrder)).size;
  const first = `${actions}${info([
    ["Material", esc(name)],
    ["ERP item code", esc(r.codes.join(" · ")) || tbc],
    ["Qty", "Planned qty × ERP BOM kg/km"],
    ["Period", esc(periodText(m))],
    ["Orders · machines", `${orders} · ${r.machines.length}`],
    ["Need · stock · short (kg)", `${kg(r.need)} · ${stockCell(r)} · ${shortCell(r)}`],
    ["Short from", r.short == null ? tbc : r.shortFrom ? dd(r.shortFrom) : "–"],
  ])}${stock}${h2("Date-wise (kg)")}${dayTable(dayRows.slice(0, 20))}${machinesFirst ? machines : ""}`;
  const head: PageHead = { orient: "port", left: `${name} – Requirement Justification`, forWho: approve, title: `${name} – requirement`, sub: "Raw Material Requirement Justification", label: `FOR ACTION – ${check} · ${approve}` };
  const itemHead: Partial<PageHead> = { left: `${name} – item-wise`, title: `${name} – item-wise (justification)`, sub: "kg = planned qty × ERP BOM kg/km" };
  const midPages = machinesFirst ? [] : ((more.length ? more : [null]) as (string[] | null)[]);
  const itemPage = 1 + midPages.length + 1;
  return doc(m, `${name} · Requirement Justification · ${cardTitle(m.issue)}`, head, [
    first,
    ...midPages.map((list, i, all) => `${actionRef(1)}${list ? `${h2("Date-wise (kg) (continued)")}${dayTable(list)}` : ""}${i === all.length - 1 ? machines : ""}`),
    ...jobPages.map((lines, i) => ({ head: itemHead, body: `${i ? actionRef(itemPage) : actions}${jobs(lines)}` })),
  ]);
}

/** The FG drums justification: drum size-wise, date-wise and order-wise, from the issue's drum requirement rows. */
function renderDrums(m: Model, input: SupplyInput, check: string, approve: string, by: string): string {
  const groups = drumGroups(input);
  const fix = m.owner("RMJ_DRUM_SIZE");
  // A row with no drum code or with a note is a question for the RM Requirement sheet.
  const open = new Map(input.drums.filter((r) => !r.drumCode || r.note).map((r) => [r.prodOrder, r.note ?? "Drum size not in RM Requirement sheet"]));
  const actions = actionPanel([{ item: "Drum code · packing length", action: "Check against RM Requirement sheet", who: check, by }, ...[...open].map(([item, action]) => ({ item, action, who: fix, by })), { item: "Requirement", action: "Assess · approve", who: approve, by }]);
  const page1 = `${actions}${info([
    ["Source – drum size", "RAW MATERIALS REQUIREMENT sheet · contract + item → packing length · drum code"],
    ["Drums", "Drum Requirement card of this issue · on the day of use"],
    ["Period", esc(periodText(m))],
    ["Orders · drums", `${new Set(input.drums.map((r) => r.prodOrder)).size} · ${groups.reduce((s, g) => s + g.drums, 0)}`],
  ])}${h2("Drum size-wise")}${table(
    [{ head: "Drum code", w: 18 }, { head: "Drum", w: 42 }, { head: "Drums", w: 10, cls: "r" }, { head: "From stock", w: 10, cls: "r" }, { head: "To assemble", w: 10, cls: "r" }, { head: "Orders", w: 10, cls: "r" }],
    groups.map((g) => tr([td(g.code ? b(g.code) : tbc), td(esc(g.size)), td(b(g.drums), "r"), td(String(g.fromStock), "r"), td(String(g.toAssemble), "r"), td(String(g.orders.size), "r")])),
  )}`;
  // Date × drum size.
  const keyOf = (r: SupplyInput["drums"][number]) => r.drumCode ?? r.drumSize;
  const byDay = Map.groupBy(input.drums, (r) => r.usedOn);
  const grid = (days: string[]) =>
    table(
      // MD 11-Dec-26: the Total column only when 2 or more drum-size columns (no repeated total).
      [{ head: "Date (used)", w: 10 }, ...groups.map((g) => ({ head: g.size, cls: "r" as const })), ...(groups.length >= 2 ? [{ head: "Total", w: 7, cls: "r" as const }] : [])],
      days.map((d) => {
        const rs = byDay.get(d)!;
        return tr([td(b(dd(d))), ...groups.map((g) => td(String(rs.filter((r) => keyOf(r) === (g.code ?? g.size)).reduce((s, r) => s + r.drumsNeeded, 0) || ""), "r")), ...(groups.length >= 2 ? [td(b(rs.reduce((s, r) => s + r.drumsNeeded, 0)), "r")] : [])]);
      }),
      "--fs:6.75pt;--hfs:6.4pt;--ph:2pt;--pv:.6pt;--hh:26pt",
    );
  // Order-wise; planned qty, machine and packing length from the plan rows fed from the drum yard.
  const fed = new Map<string, { qty: number; unit: string; machine: string; metres: number | null }>();
  for (const j of m.d.jobs) {
    const f = j.qty > 0 ? (j.feeds ?? []).find((x) => x.source === "DRUM_YARD") : undefined;
    if (!f) continue;
    const x = fed.get(j.prodOrder) ?? fed.set(j.prodOrder, { qty: 0, unit: j.unit, machine: j.machine, metres: f.drumMetres ?? null }).get(j.prodOrder)!;
    x.qty += j.qty;
  }
  const orders = [...Map.groupBy(input.drums, (r) => `${r.prodOrder}|${keyOf(r)}`).values()];
  const orderTable = (list: typeof orders) =>
    table(
      [{ head: "Production order", w: 13 }, { head: "Party · item · machine", w: 30 }, { head: "Planned qty", w: 10, cls: "r" }, { head: "Packing m", w: 9, cls: "r" }, { head: "Drum code · drum", w: 22 }, { head: "Drums", w: 6, cls: "r" }, { head: "Dates", w: 10 }],
      list.map((rs) => {
        const r = rs[0], p = fed.get(r.prodOrder), ds = rs.map((x) => x.usedOn).sort();
        return tr([td(b(r.prodOrder)), td(esc([r.partyCable, p?.machine].filter(Boolean).join(" · "))), td(p ? `${p.qty.toFixed(2)} ${esc(p.unit)}` : tbc, "r"), td(p?.metres ? p.metres.toLocaleString("en-US") : tbc, "r"), td(`${r.drumCode ? esc(r.drumCode) : tbc} · ${esc(r.drumSize)}`), td(b(rs.reduce((s, x) => s + x.drumsNeeded, 0)), "r"), td(dates(ds[0], ds.at(-1)!))]);
      }),
      DENSE,
    );
  const dayPages = chunk([...byDay.keys()].sort(), 45), orderPages = chunk(orders, 30);
  const head: PageHead = { orient: "port", left: "FG Drums – Requirement Justification", forWho: approve, title: "FG drums – requirement", sub: "Raw Material Requirement Justification", label: `FOR ACTION – ${[...new Set([check, ...(open.size ? [fix] : []), approve])].join(" · ")}` };
  return doc(m, `FG drums · Requirement Justification · ${cardTitle(m.issue)}`, head, [
    page1,
    ...dayPages.map((days) => ({ head: { left: "FG Drums – date-wise", title: "FG drums – date-wise", sub: "Drums on the day of use · drum size-wise" }, body: `${actionRef(1)}${grid(days)}` })),
    ...orderPages.map((list) => ({ head: { left: "FG Drums – order-wise", title: "FG drums – order-wise (justification)", sub: "Drums as on the Drum Requirement card · packing length from the plan row" }, body: `${actionRef(1)}${orderTable(list)}` })),
  ]);
}

/** For the render script: the card of the model's own issue, read from the database. */
export const renderSupplyPlanDb = async (m: Model, db: Db) => renderSupplyPlan(m, await loadSupplyInput(db, m.issue.id));
export const renderRmjDb = async (m: Model, material: string, db: Db) => renderRmj(m, await loadSupplyInput(db, m.issue.id), material);
