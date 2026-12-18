// Part 3, Raw material, in the Card No. 3 layout (Production_Card_No3_HTML_Parts_1-8, 08-Dec-26): the issue plan as a
// date × material grid in kg, which machine takes each material, then the RM store's daily issue list machine-wise.
// Fixed wording is the issued card's; quantities come from the plan rows, names, labels and the stock-check time from R2.
import { cardTitle } from "../data.ts";
import { esc, kg, TO_CONFIRM } from "./html.ts";
import type { Model } from "./model.ts";
import { actionPanel, actionRef, b, C3, chunk, dd, doc, periodText, table, td, tr, type Col, type PageHead } from "./no3.ts";

/** Material columns on one grid page, and date rows on a part's first page (it holds the action panel) and later pages – as issued. */
const GRID_COLS = 15, GRID_FIRST = 11, GRID_NEXT = 13;
/** Rows of the machine table and of one daily-issue page (date rows counted); ERP names wrap, so fewer than the sheet could hold. */
const MC_ROWS = 21, DAILY_ROWS = 30;

const cut = <T>(list: T[], first: number, next: number) => [list.slice(0, first), ...(list.length > first ? chunk(list.slice(first), next) : [])];
const add = (map: Map<string, number>, key: string, n: number) => map.set(key, (map.get(key) ?? 0) + n);

export function renderRaw(m: Model): string {
  // Materials by total, largest first; machines in plan order; the daily list by machine then material.
  const by = new Map<string, { total: number; machines: Map<string, number>; days: Map<string, number> }>();
  const daily = new Map<string, Map<string, number>>();
  for (const j of m.d.jobs) {
    if (j.qty <= 0) continue;
    for (const { material, kg: k } of j.materials ?? []) {
      const x = by.get(material) ?? by.set(material, { total: 0, machines: new Map(), days: new Map() }).get(material)!;
      x.total += k;
      add(x.machines, j.machine, k);
      add(x.days, j.day, k);
      add(daily.get(j.day) ?? daily.set(j.day, new Map()).get(j.day)!, `${j.machine}\t${material}`, k);
    }
  }
  const mats = [...by].sort((a, c) => c[1].total - a[1].total);
  const days = [...new Set([...m.days, ...daily.keys()])].sort();
  const who = m.owner("RM_ISSUE");
  const team = m.owner("RM_STORE_TEAM");
  const responsible = `Responsible: ${m.owner("RM_RESPONSIBLE")}`;
  const period = periodText(m);

  type Body = { head: Partial<PageHead>; body: string };
  const bodies: Body[] = [];
  /** A run of pages under one head: the action panel on the first, a pointer back to it on the rest. */
  const section = (head: Partial<PageHead>, actions: string, tables: string[]) => {
    const first = bodies.length + 1;
    tables.forEach((t, i) => bodies.push({ head, body: `${i ? actionRef(first) : actions}\n${t}` }));
  };

  const issue = actionPanel([
    { item: "Issue to machine", action: "Date-wise · morning of the date · qty below", who, by: "Each morning" },
    { item: "Stock check", action: `RM Control stock vs total below · short items to ${m.owner("RM_SHORTAGE")}`, who, by: `${dd(m.d0)} ${m.label("format:stockCheckTime", m.label("format:actionByTime", "08:00"))}` },
  ]);
  const parts = chunk(mats, GRID_COLS);
  parts.forEach((ms, i) => {
    const w = 90 / GRID_COLS;
    const cols: Col[] = [{ head: "Date", w: 5 }, ...ms.map(([mat]) => ({ head: mat, w, cls: "r" as const })), { head: "Issued ✓", w: 5, cls: "c" }];
    const rows = [
      ...days.map((d) => tr([td(b(dd(d))), ...ms.map(([, x]) => td(x.days.has(d) ? b(kg(x.days.get(d)!)) : "", "r")), td("")])),
      tr([td(b("Total", "cn")), ...ms.map(([, x]) => td(b(kg(x.total), "cn"), "r")), td("")], `background:${C3.total}`),
    ];
    section(
      { title: `Raw material issue plan (kg) – ${i + 1} of ${parts.length}`, sub: `${period} · qty = planned qty × ERP BOM kg/km` },
      issue,
      // Long ERP names break anywhere in the heading, so the fixed columns never push the grid off the sheet.
      cut(rows, GRID_FIRST, GRID_NEXT).map((r) => table(cols, r, "--fs:8.6pt;--hfs:6.4pt;--ph:2.5pt;--pv:1.3pt;--hh:26pt;overflow-wrap:anywhere")),
    );
  });

  section(
    { title: "Which machine takes each material (kg)" },
    actionPanel([{ item: "Issue to machine", action: "Machine-wise qty below", who, by: "Each morning" }]),
    chunk(mats, MC_ROWS).map((ms) =>
      table(
        [{ head: "Material", w: 24 }, { head: "Machine (kg)", w: 68 }, { head: "Total kg", w: 8, cls: "r" }],
        ms.map(([mat, x]) => tr([td(b(mat)), td(b([...x.machines].map(([mc, k]) => `${mc} ${kg(k)}`).join(" · "))), td(b(kg(x.total)), "r")])),
        "--pv:1.4pt",
      ),
    ),
  );

  // Daily issue, portrait: whole days packed onto a page; a day longer than a page is cut and its date row repeated.
  const legend = `<div style="display:flex;align-items:center;gap:5pt;margin:6pt 0 3pt;font-size:8.25pt"><span class="pill opill" style="margin:0">${b("TODAY", "ct")}</span></div>`;
  const dailyActions = actionPanel([
    { item: "Issue to machine", action: "Qty below · tick Done", who: team, by: "Each morning" },
  ]);
  const DAILY_COLS: Col[] = [{ head: "Machine", w: 14 }, { head: "Material", w: 40 }, { head: "kg", w: 9, cls: "r" }, { head: "Issued by", w: 30 }, { head: "Done", w: 7 }];
  const sheets: { days: string[]; rows: string[] }[] = [];
  for (const d of [...daily.keys()].sort()) {
    const today = d === m.d0;
    for (const items of chunk([...daily.get(d)!].sort(([a], [c]) => (a < c ? -1 : 1)), DAILY_ROWS - 1)) {
      const rows = [
        `<tr${today ? ' class="ol olt"' : ""} style="background:${C3.total}"><td colspan="4"><span class="w7">${dd(d)}${today ? " · TODAY" : ""}</span></td><td></td></tr>`,
        ...items.map(([key, k], i) => {
          const [mc, mat] = key.split("\t");
          // Kharagpur cards only (user, 09-Dec-26): every issue is from the KGP RM store, so no "From" column or lorry rows.
          return `<tr${today ? ` class="ol${i === items.length - 1 ? " olb" : ""}"` : ""}>${td(esc(mc))}${td(esc(mat))}${td(b(kg(k)), "r")}${td(team === TO_CONFIRM ? b(team, "co") : esc(team))}${td("")}</tr>`;
        }),
      ];
      const last = sheets.at(-1);
      if (last && last.rows.length + rows.length <= DAILY_ROWS) (last.days.push(d), last.rows.push(...rows));
      else sheets.push({ days: [d], rows });
    }
  }
  for (const s of sheets) {
    const [a, z] = [s.days[0], s.days.at(-1)!];
    bodies.push({
      head: { orient: "port", left: "Raw Material Issue – daily issue", forWho: `${responsible} | RM store – ${team}`, title: `Daily issue plan – machine-wise · ${a === z ? dd(a) : `${dd(a)} – ${dd(z)}`}`, sub: "", label: m.label("page:Raw material daily", "FOR ACTION – RM store") },
      body: `${dailyActions}\n${legend}\n${table(DAILY_COLS, s.rows, "--fs:7.12pt;--hfs:7.12pt;--pv:.9pt;--ph:3.4pt;--hh:12.75pt")}`,
    });
  }

  return doc(m, `Raw material · ${cardTitle(m.issue)}`, { orient: "land", left: "Raw Material Issue", forWho: responsible, title: "", label: m.label("page:Raw material") }, bodies);
}
