// Card 1 as the template HTML (guide v4 section 5): the template's CSS kept as given, its data-section blocks filled
// from the stored issue. Fixed code only: the same issue always gives the same page.
import { forPlant, PLANTS, type PlantId } from "../plants.ts";
import { CARD1_CSS } from "./card1-style.ts";
import { addDays, dayIndex, dddDMon, dMon } from "./calendar.ts";
import type { Rules } from "./rules.ts";
import type { Day, PlanRow } from "./sheet.ts";

export type Card1Input = {
  issue: { cardNo: number | null; version: string; d0: Day; periodEnd: Day | null; s8PulledAt: string | null; bottleneck: string | null; review: boolean; halts?: { machine: string; day: Day; note: string }[] };
  rows: PlanRow[];
  notPlanned: { orderText: string; reason: string }[];
  toConfirm: string[];
  rules: Rules;
  /** Men per shift by S4 machine name. */
  men: Map<string, number | null>;
  /** Plant of the card: its name in the header and titles; unset = Kharagpur. */
  plant?: PlantId;
};

const esc = (v: unknown) => String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const kg = (n: number) => Math.round(n).toLocaleString("en-US");
const one = (n: number) => n.toFixed(1);
const sumBy = <T>(list: T[], f: (x: T) => number) => list.reduce((s, x) => s + f(x), 0);
const LABOUR = "the labour can be utilized for some other purposes";
const facts = (rows: [string, string, string?][]) =>
  `<table class=facts data-section='facts'>${rows.map(([l, v, cls]) => `<tr><td class=fl>${esc(l)}</td><td${cls ? ` class=${cls}` : ""}>${v}</td></tr>`).join("")}</table>`;

export function renderCard1({ issue, rows, notPlanned, toConfirm, rules, men, plant = "kgp" }: Card1Input): string {
  const cardNo = issue.cardNo ?? "–";
  const end = issue.periodEnd ?? rows.filter((r) => r.qty > 0).map((r) => r.day).sort().at(-1) ?? issue.d0;
  const n = dayIndex(end, issue.d0) + 1;
  const days = Array.from({ length: n }, (_, i) => addDays(issue.d0, i));
  const period = esc(`${dMon(issue.d0)} to ${dMon(end)} ${end.slice(0, 4)} (${n} days – till the last day of the approved Club & Run plan)`);
  const cf = rules.cardFormat;
  const action = cf.action.replace(/\s*\(.*\)\s*$/, "");
  const work = rows.filter((r) => r.qty > 0);
  const byMachine = Map.groupBy(rows, (r) => r.machine);
  const bottleneck = issue.bottleneck;

  // Working days: order-wise = days with a job; wire drawing = days of the machines it feeds (5.1).
  const workDays = (m: Rules["machines"][number]): Set<Day> =>
    new Set(m.orderWise ? (byMachine.get(m.machine) ?? []).filter((r) => r.qty > 0).map((r) => r.day) : (m.workDaysFrom ?? []).flatMap((f) => (byMachine.get(f) ?? []).filter((r) => r.qty > 0).map((r) => r.day)));
  const plannedText = (m: Rules["machines"][number], w: number) => {
    if (!m.orderWise) return `runs ${w} days`;
    const units = Map.groupBy((byMachine.get(m.machine) ?? []).filter((r) => r.qty > 0), (r) => r.unit);
    return [...units].map(([u, rs]) => `${one(sumBy(rs, (r) => r.qty))} ${u}`).join(" + ") || "–";
  };
  const load = (m: string, w: number): [string, string] =>
    m === bottleneck ? ["Slowest step – this machine decides the finish date", "bn"]
    : w === 0 ? [`No work in this period – ${LABOUR}`, "att"]
    : w <= cf.lowLoadDays ? [`Low – works only ${w} of ${n} days. On the other days ${LABOUR}`, "att"]
    : ["Normal", ""];
  const menOf = (m: Rules["machines"][number]) => men.get(m.s4Name) ?? null;

  const head = (act: string, grp: string, title: string) =>
    `<div class=page><div><span class=cardno>Production Card No. ${esc(cardNo)}</span><span class=action>${esc(act)}</span></div><div class=grp>${esc(PLANTS[plant].place)} plant · ${esc(grp)}</div><h1>${esc(title)}</h1>${issue.review ? "<div class=rev>FOR REVIEW PURPOSE ONLY – draft shown to the MD, not issued to the plant</div>" : ""}`;
  const foot = "</div>";

  // ── 5.1 cover ──
  const fed = work.filter((r) => /ready in stock|from store/i.test(r.feed) || r.feed.startsWith("Aluminium")).length;
  const drumLines = work.filter((r) => r.feedStatus === "drum").length;
  const acsrMachines = [...new Set(rules.acsr.map((a) => a.machine))].join(", ");
  const glance = rules.machines
    .toSorted((a, b) => a.seq - b.seq)
    .map((m) => {
      const w = workDays(m).size;
      const [text, cls] = load(m.machine, w);
      const menN = menOf(m);
      return `<tr><td><b>${esc(m.machine)}</b></td><td>${esc(m.group)}</td><td class=num>${w} of ${n}</td><td>${esc(plannedText(m, w))}</td><td class='${cls}'>${esc(text)}</td><td class=num>${menN === null ? "<span class=att>to confirm</span>" : menN}</td></tr>`;
    })
    .join("");
  const cover =
    head(action, "Cover", forPlant(plant, String(cf.title ?? "KGP Machine Production Cards"))) +
    `<div class=top><div class=l>${facts([
      ["Card period", period],
      ["Data", esc(`Balances: SFG dashboard live as of ${issue.s8PulledAt ?? "–"} (pulled fresh for this card). Lots: Club & Run sheet, only lots ticked “Approved by MD”, in run order.`)],
      ["Machines", esc(`${rules.machines.length}, one or more pages each, in process order: wire drawing → skip → multistrand → laying → armouring → extruders, Sioplas and curing`)],
      ["Stage-feed check", esc(`Job lines checked ${work.length} · feed in stock or from the store ${fed} · feed made by the previous machine a day or more ahead ${work.length - fed} · same day – no margin 0 · feed missing 0`)],
      ["Need drums from the yard", esc(`${drumLines} ACSR lines (${acsrMachines}) – drums must be assembled the day before`), "att"],
      ["Slowest step", esc(`${bottleneck ?? "–"} – it decides the finish date`), "att"],
      ["Men on each machine", "Men needed per shift is on each machine page. Names are only on the Labour Allocation Card."],
      ["Raw material", "Issue plan for the store on the next page; each machine page shows its own issue"],
    ])}</div><div class=r><div class=how><b>How to read this card</b><br>One page (or more) per machine. On each page: what the machine makes, the calendar of work days, the jobs day by day with the production order, quantity, raw material and where its feed comes from, and the raw material to issue to that machine. Follow only the card with the highest Production Card No.</div>` +
    `<div class=leg><span class='sw work'></span>Working day &nbsp; <span class='sw idle'></span>Off day &nbsp; <span class='sw out'></span>Outside the card<br><span class=att>Orange</span> = needs attention &nbsp; <span class=bn>&nbsp;Red&nbsp;</span> = slowest step</div></div></div>` +
    `<h2>All machines at a glance</h2><table data-section='cover-glance'><thead><tr><th>Machine</th><th>Group</th><th>Working days</th><th>Planned in this period</th><th>Load</th><th>Men per shift</th></tr></thead><tbody>${glance}</tbody></table>` +
    `<h2>Not planned on this card</h2><table data-section='cover-not-planned'><thead><tr><th style='width:40%'>Order</th><th>Reason</th></tr></thead><tbody>${notPlanned.map((x) => `<tr><td>${esc(x.orderText)}</td><td class=att>${esc(x.reason)}</td></tr>`).join("") || "<tr><td colspan=2>–</td></tr>"}</tbody></table>` +
    `<h2>To confirm</h2><table data-section='cover-to-confirm'><thead><tr><th style='width:5%'>No.</th><th>Item</th></tr></thead><tbody>${toConfirm.map((t, i) => `<tr><td class=num>${i + 1}</td><td>${esc(t)}</td></tr>`).join("") || "<tr><td colspan=2>–</td></tr>"}</tbody></table>` +
    foot;

  // ── 5.2 raw material issue plan ──
  const mats = work.flatMap((r) => (r.materials ?? []).map((m) => ({ ...m, machine: r.machine, day: r.day })));
  const totals = [...Map.groupBy(mats, (m) => m.material)].map(([material, ms]) => ({ material, kg: sumBy(ms, (m) => m.kg), ms })).sort((a, b) => b.kg - a.kg || a.material.localeCompare(b.material));
  const perMachine = (ms: typeof mats) => [...Map.groupBy(ms, (m) => m.machine)].sort(([a], [b]) => a.localeCompare(b));
  const rmTotal = totals.map((t) => `<tr><td>${esc(t.material)}</td><td class=num><b>${kg(t.kg)}</b></td><td class=sm>${perMachine(t.ms).map(([m, x]) => `${esc(m)} ${kg(sumBy(x, (y) => y.kg))}`).join(" · ")}</td></tr>`).join("");
  const rmByDate = days
    .flatMap((d) => {
      const list = [...Map.groupBy(mats.filter((m) => m.day === d), (m) => m.material)].map(([material, ms]) => ({ material, kg: sumBy(ms, (m) => m.kg), machines: perMachine(ms).map(([m]) => m) })).sort((a, b) => b.kg - a.kg || a.material.localeCompare(b.material));
      return list.length ? [`<tbody>${list.map((x, i) => `<tr><td>${i ? "" : esc(dddDMon(d))}</td><td>${esc(x.material)}</td><td class=num>${kg(x.kg)}</td><td class=sm>${esc(x.machines.join(", "))}</td></tr>`).join("")}</tbody>`] : [];
    })
    .join("");
  const rmPage =
    head(cf.rmAction, "Raw material", "Raw material issue plan – for the KGP RM store") +
    facts([
      ["Card period", period],
      ["Quantity", "Planned quantity × ERP bill of material (kg per km). Issue on the morning of the date, for the day and night shift of that date."],
      ["Stock check", "Against KGP RM Control – Opening Stock, Issue &amp; Requisition; shortages go on the KGP Raw Material Requisition."],
    ]) +
    `<h3>Total for the card period, and which machine takes it</h3><table data-section='rm-total'><thead><tr><th style='width:30%'>Material</th><th style='width:12%'>Total kg</th><th>Machine (kg)</th></tr></thead><tbody>${rmTotal || "<tr><td colspan=3>–</td></tr>"}</tbody></table>` +
    `<h3>Issue date by date</h3><table class=jobs data-section='rm-by-date'><thead><tr><th style='width:10%'>Date</th><th style='width:35%'>Material</th><th style='width:12%'>kg</th><th>Machines</th></tr></thead>${rmByDate}</table>` +
    foot;

  // ── 5.3 one page block per machine ──
  const monday = addDays(issue.d0, -((new Date(`${issue.d0}T00:00:00Z`).getUTCDay() + 6) % 7));
  const sunday = addDays(end, (7 - new Date(`${end}T00:00:00Z`).getUTCDay()) % 7);
  const pages = rules.machines.toSorted((a, b) => a.seq - b.seq).map((m) => {
    const mine = byMachine.get(m.machine) ?? [];
    const wd = workDays(m);
    const w = wd.size;
    const [loadText, loadCls] = load(m.machine, w);
    const menN = menOf(m);
    const menText = w === 0 ? "None in this period" : menN === null ? "<span class=att>Men per shift not set in “KHG Machines to Run Daily” – MD to fill</span>" : `${menN} in each shift · names are on the Labour Allocation Card`;
    // "●": a job whose kind (text before " – ") differs from the machine's previous job, or one that says "change".
    const dots = new Set<Day>();
    mine.filter((r) => r.qty > 0).forEach((r, i, a) => {
      if (/change/i.test(r.job) || (i > 0 && r.job.split(" – ")[0] !== a[i - 1].job.split(" – ")[0])) dots.add(r.day);
    });
    const unit = mine.find((r) => r.qty > 0)?.unit ?? "km";
    const weeks: string[] = [];
    for (let d = monday, first = true; d <= sunday; d = addDays(d, 7)) {
      weeks.push(
        `<tr>${Array.from({ length: 7 }, (_, i) => {
          const day = addDays(d, i);
          const date = Number(day.slice(8));
          const label = `${date === 1 || (first && i === 0) ? dMon(day) : date}${dots.has(day) ? " ●" : ""}`;
          if (day < issue.d0 || day > end) return `<td class=out><div class=cd>${label}</div></td>`;
          if (wd.has(day)) return `<td class=work><div class=cd>${label}</div><div class=cq>${m.orderWise ? one(sumBy(mine.filter((r) => r.day === day), (r) => r.qty)) : "runs"}</div></td>`;
          return `<td class=idle><div class=cd>${label}</div><div class=cq0>${issue.halts?.some((h) => h.machine === m.machine && h.day === day) || mine.some((r) => r.day === day && r.feedStatus === "halt") ? "halt – changeover" : "off"}</div></td>`;
        }).join("")}</tr>`,
      );
      first = false;
    }
    const cal =
      `<h3>Work days in this card</h3><table class=cal data-section='calendar'><thead><tr>${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((x) => `<th>${x}</th>`).join("")}</tr></thead>${weeks.join("")}</table>` +
      `<div class=leg style='margin-top:4px'><span class='sw work'></span>Working day. Big number = ${esc(unit)} planned that day &nbsp; ${dots.size ? "● = size or material changes that day &nbsp; " : ""}<span class='sw idle'></span>Off day (no work) &nbsp; <span class='sw out'></span>Outside this card</div>`;
    const top =
      `<div class=top><div class=l>${facts([
        ["Machine group", esc(m.group)],
        ["Makes", esc(m.makes)],
        ["Runs", esc(m.runs)],
        ["Daily speed / limit", esc(m.speedText)],
        ["Feed comes from", esc(m.feedText)],
        ["Men needed", menText],
        ["Card period", period],
        ["Planned in this period", `<b>${m.orderWise ? esc(plannedText(m, w)) : "runs"}</b> on ${w} of ${n} days`],
        ["Load", esc(loadText), loadCls],
        ["Note", esc(m.note || "–")],
      ])}</div><div class=r>${cal}</div></div>`;

    let body: string;
    if (!m.orderWise) {
      const fedTo = (m.workDaysFrom ?? []).filter((f) => (byMachine.get(f) ?? []).some((r) => r.qty > 0));
      body = `<div class=how>This machine has no order-wise job list. It runs on the ${w} green days to supply wire to ${esc(fedTo.join(", ") || "–")}.</div>`;
    } else if (!mine.length) {
      body = `<div class=how><span class=att>No job on this machine in this card. The labour can be utilized for some other purposes.</span></div>`;
    } else {
      const jobs = [...Map.groupBy(mine, (r) => r.day)]
        .map(([day, rs]) =>
          `<tbody>${rs
            .map((r, i) => {
              const halt = r.feedStatus === "halt";
              const feed = esc(r.feed).replace(/ \| /g, "<br>") + (r.feedStatus === "drum" && r.drumNote ? `<div class=drum>${esc(r.drumNote)}</div>` : "");
              return `<tr><td>${i ? "" : `<b>${esc(dddDMon(day))}</b>`}</td><td>${esc(r.prodOrder)}<div class=sm>${esc(r.mc)}</div></td><td>${esc(r.partyCable)}<div class='sm${/change/i.test(r.job) ? " att" : ""}'>${esc(r.job)}</div></td><td>${esc(r.sizeCore)}</td><td>${esc(r.lot)}</td><td class=num>${r.qty > 0 ? `${r.qty.toFixed(2)} ${esc(r.unit)}` : "–"}</td><td class=sm>${esc(r.material)}</td><td${halt ? " class=att" : ""}>${feed}</td></tr>`;
            })
            .join("")}</tbody>`,
        )
        .join("");
      const cols = [...new Set(mine.flatMap((r) => (r.materials ?? []).map((x) => x.material)))];
      const kgOf = (rs: PlanRow[], mat: string) => sumBy(rs.flatMap((r) => r.materials ?? []).filter((x) => x.material === mat), (x) => x.kg);
      const rmRows = [...Map.groupBy(mine.filter((r) => r.materials?.length), (r) => r.day)]
        .map(([day, rs]) => `<tr><td>${esc(dddDMon(day))}</td>${cols.map((c) => (kgOf(rs, c) ? `<td class=num>${kg(kgOf(rs, c))}</td>` : "<td></td>")).join("")}</tr>`)
        .join("");
      const rm = cols.length
        ? `<h3>Raw material to issue to this machine, date by date (kg)</h3><table data-section='machine-rm'><thead><tr class=mh><th colspan=${cols.length + 1}>${esc(m.machine)} · Raw material (continued)</th></tr><tr><th>Date</th>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rmRows}<tr><td><b>Total</b></td>${cols.map((c) => `<td class=num><b>${kg(kgOf(mine, c))}</b></td>`).join("")}</tr></tbody></table>`
        : "";
      body =
        `<div class=how>How to read the table: one line = one job for one day, in the order to run it. The date is on the first line of each day. “Feed” says where the material for the job comes from: ready in stock, or made by the previous machine on the dates shown.</div>` +
        `<table class=jobs data-section='machine-jobs'><colgroup>${[7, 10, 18, 9, 6, 9, 17, 24].map((x) => `<col style='width:${x}%'>`).join("")}</colgroup><thead><tr class=mh><th colspan=8>${esc(m.machine)} · Jobs, day by day (continued)</th></tr><tr><th>Date</th><th>Production order</th><th>Customer · cable</th><th>Core</th><th>Lot</th><th>Planned qty</th><th>Material to be used</th><th>Feed – where it comes from</th></tr></thead>${jobs}</table>` +
        rm;
    }
    return head(w === 0 ? "FOR INFORMATION ONLY" : action, m.group, m.machine) + top + body + foot;
  });

  const title = `${forPlant(plant, "KGP")} Machine Production Cards · Production Card No. ${cardNo}`;
  const page = `@page{size:A4 landscape;margin:16mm 9mm 12mm 9mm;
 @top-left{content:"${title}";font:700 9pt Roboto;color:#1c3a6b}
 @top-right{content:"Card No. ${cardNo} · Page " counter(page) " of " counter(pages);font:700 11pt Roboto;color:#1c3a6b}}`;
  // One watermark only: print repeats a fixed element on every page, so one per page block would stack (guide 5: one per page).
  return `<!DOCTYPE html><html><head><meta charset=utf-8><title>${esc(`${forPlant(plant, "KGP")} Machine Production Cards – Production Card No. ${cardNo}`)}</title><style>${page}${CARD1_CSS}</style></head><body>${issue.review ? "<div class=wm>FOR REVIEW PURPOSE ONLY</div>" : ""}${cover}${rmPage}${pages.join("")}</body></html>`;
}
