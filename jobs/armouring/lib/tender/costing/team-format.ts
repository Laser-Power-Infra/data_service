// The AI costing in the costing team's own format (Puja, 15-Dec-26: "costing preparation logic with the format not referred"):
// the team's template (lib/tender/costing/templates/team-costing-template.xlsx = Touhid's Costing_22345 with its rows cleared), both tabs:
//   - "AUTO CALCULATION SHEET (2)": row 1 layer groups, row 2 the template's fixed RM columns, row 3 RM rate (Rs/kg), one item per row
//     from row 4 with the template's formulas (TOTAL RM COST = SUMPRODUCT(rates, weights) + drum; MFG, PROF, extra on RM; Intt, Insp,
//     TTR on 1st EX-WORKS; EX-WORKS rounded to Rs 10), then the template's "TOTAL =" row.
//   - "Sheet1": layer-wise, per item: for each layer the RM, its rate, weight and cost, then the markup and price columns.
// An RM the template has no column for, and every assumption, goes to a "NOTES (AI)" tab: the template itself is not altered.
import ExcelJS from "exceljs";
import path from "node:path";
import { rmKey } from "./compare.ts";
import type { CostingRunView } from "./run.ts";

const TEMPLATE = path.join(process.cwd(), "lib", "tender", "costing", "templates", "team-costing-template.xlsx");
const AUTO = "AUTO CALCULATION SHEET (2)";
const MONEY = "#,##0.00", PCT = "0.00%";

type Item = CostingRunView["items"][number];
/** Copper tape by thickness: "Copper Tape -50X0.10" and "Coper tape - 0.1 mm" are the same RM. */
const tapeKey = (s: string) => { const m = /cop+er\s*tape/i.test(s) ? s.match(/(\d*\.\d+)\s*(mm)?\s*(\(double\))?\s*$/i) : null; return m ? `cutape${Number(m[1])}${m[3] ? "d" : ""}` : `x${s}`; };
const n = (v: string | null | undefined) => (v == null || v === "" ? 0 : Number(v));

/** The template's RM columns (row 2, N..CF) with the layer group each sits under (row 1 labels run to the next label). */
function rmColumns(ws: ExcelJS.Worksheet): { col: number; name: string; group: string }[] {
  const out: { col: number; name: string; group: string }[] = [];
  let group = "";
  for (let c = 14; c <= 84; c++) {
    const g = ws.getRow(1).getCell(c).value;
    if (g != null && String(g).trim()) group = String(g).trim();
    const name = ws.getRow(2).getCell(c).value;
    if (name != null && String(name).trim()) out.push({ col: c, name: String(name).trim(), group });
  }
  return out;
}

/** Markups of an item as fractions; Intt is stored in %, special VA sits with PROF (as the run's own sheet). */
function pcts(it: Item) {
  const p = it.pct ?? { mfg: 0, profit: 0, insp: 0, ttr: 0, gst: 0 };
  return { extra: p.extra ?? 0, mfg: p.mfg, prof: p.profit + n(it.va_pct), intt: n(it.intt_pct) / 100, insp: p.insp, ttr: p.ttr, gst: p.gst };
}

export async function teamFormatWorkbook(run: CostingRunView): Promise<{ buffer: Buffer; notes: string[]; itemNotes: string[][]; docketNotes: string[] }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(TEMPLATE);
  const auto = wb.getWorksheet(AUTO)!, s1 = wb.getWorksheet("Sheet1")!;
  const cols = rmColumns(auto);
  const notes: string[] = [`Docket ${run.docket_no}, AI costing Rev ${run.revision} of ${run.created_at}; RM rates ${run.rm_rate_policy}${run.rm_base_date ? ` as of ${run.rm_base_date}` : ""}.`];

  // Each item's RMs placed in the template's columns: the first column whose RM name matches; same name twice in the template
  // (e.g. PVC Type ST-2 under Inner and Outer Sheath) takes the next free one for the item's next layer of that RM.
  const baseDateOf = (it: Item) => (it.rm_rate_policy === "PV" || run.rm_rate_policy === "PV") && (it.rm_base_date || run.rm_base_date)
    ? String(it.rm_base_date || run.rm_base_date).slice(0, 10) : String(run.created_at).slice(0, 10);
  const rate = new Map<number, number>();
  const other = run.items.map(() => 0);
  const placed = run.items.map((it) => {
    const used = new Set<number>(), at = new Map<number, number>();
    for (const r of it.rm) {
      const kg = n(r.consumption);
      if (!kg) continue;
      const same = (c: { name: string }) => rmKey(c.name) === rmKey(r.rm_name) || tapeKey(c.name) === tapeKey(r.rm_name);
      const hit = cols.find((c) => same(c) && !used.has(c.col)) ?? cols.find(same);
      if (!hit) {
        // no template column: its cost goes to OTHER RM COST (AI), which TOTAL RM COST adds, so the total stays right
        other[run.items.indexOf(it)] += kg * n(r.rate);
        notes.push(`${it.it_code}: RM "${r.rm_name}" ${kg} kg/km at Rs ${r.rate ?? "?"}/kg has no column in the template: its cost is in OTHER RM COST (AI), column DA.`);
        continue;
      }
      used.add(hit.col);
      at.set(hit.col, (at.get(hit.col) ?? 0) + kg);
      if (r.rate != null) {
        const had = rate.get(hit.col);
        if (had == null) rate.set(hit.col, Number(r.rate));
        else if (had !== Number(r.rate)) notes.push(`${it.it_code}: ${r.rm_name} rate ${r.rate} differs from ${had} in row 3 (one rate per column in the template)`);
      }
    }
    return at;
  });

  if (other.some(Boolean)) { auto.getRow(2).getCell("DA").value = "OTHER RM COST (AI)"; auto.getRow(1).getCell("DA").value = "RMs with no template column, see notes"; }
  // row 3: rates
  for (const [c, v] of rate) { const cell = auto.getRow(3).getCell(c); cell.value = v; cell.numFmt = MONEY; }

  const first = 4, last = first + run.items.length - 1;
  run.items.forEach((it, i) => {
    const r = first + i, row = auto.getRow(r), p = pcts(it);
    const [name, code] = (it.erp_item ?? "").split("@");
    const set = (col: string, v: ExcelJS.CellValue, fmt?: string) => { const cell = row.getCell(col); cell.value = v; if (fmt) cell.numFmt = fmt; };
    const f = (formula: string) => ({ formula });
    // Base date (Puja, 16-Dec-26): a FIRM line = the day the costing was made; a variable (PV) line = its own base date
    set("A", run.docket_no); set("B", new Date(`${baseDateOf(it)}T00:00:00Z`), "dddd, mmmm dd, yyyy");
    set("C", (code ?? "").trim()); set("D", (name ?? "").trim());
    set("E", f(`ROUND((CS${r}+CU${r}+CW${r}+CY${r}),-1)`), MONEY);
    set("F", n(it.freight), MONEY);
    set("G", f(`ROUNDUP((E${r}+F${r}),0)`), MONEY);
    set("H", p.gst, PCT);
    set("I", f(`G${r}*H${r}`), MONEY);
    set("J", f(`G${r}+I${r}`), MONEY);
    set("K", n(it.qty)); set("L", it.unit ?? "KMS");
    set("M", f(`J${r}*K${r}`), MONEY);
    for (const [c, kg] of placed[i]) row.getCell(c).value = kg;
    set("CK", n(it.drum_cost), MONEY);
    if (other[i]) set("DA", other[i], MONEY);
    set("CL", f(other[i] ? `SUMPRODUCT($N$3:$CF$3,N${r}:CF${r})+CK${r}+DA${r}` : `SUMPRODUCT($N$3:$CF$3,N${r}:CF${r})+CK${r}`), MONEY);
    set("CM", p.extra, PCT); set("CN", f(`CL${r}*CM${r}`), MONEY);
    set("CO", p.mfg, PCT); set("CP", f(`CL${r}*CO${r}`), MONEY);
    set("CQ", p.prof, PCT); set("CR", f(`CL${r}*CQ${r}`), MONEY);
    set("CS", f(`CL${r}+CN${r}+CP${r}+CR${r}`), MONEY);
    set("CT", p.intt, PCT); set("CU", f(`CS${r}*CT${r}`), MONEY);
    set("CV", p.insp, PCT); set("CW", f(`CS${r}*CV${r}`), MONEY);
    set("CX", p.ttr, PCT); set("CY", f(`CX${r}*CS${r}`), MONEY);
    for (const w of (it.warnings as unknown as string[]) ?? []) notes.push(`${it.it_code}: ${w}`);
    if (it.bom_match_note) notes.push(`${it.it_code}: ${it.bom_match_note}`);
  });
  const tot = auto.getRow(last + 1);
  tot.getCell("E").value = "TOTAL = ";
  tot.getCell("G").value = { formula: `SUMPRODUCT(G${first}:G${last},K${first}:K${last})` }; tot.getCell("G").numFmt = MONEY;
  tot.getCell("M").value = { formula: `SUM(M${first}:M${last})` }; tot.getCell("M").numFmt = MONEY;

  // Sheet1: layer-wise. Its layer blocks are 4 columns (RM, RM rate, weight, cost) from F, named in row 1 ("Conductor", "RM Rate(Conductor)", ...).
  const blocks: { col: number; layer: string }[] = [];
  for (let c = 6; c <= 80; c += 4) {
    const h = s1.getRow(1).getCell(c).value;
    if (h != null && String(h).trim() && !/drum cost/i.test(String(h))) blocks.push({ col: c, layer: String(h).trim() });
  }
  const layerKey = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  run.items.forEach((it, i) => {
    const r = 2 + i, row = s1.getRow(r), p = pcts(it);
    const [name, code] = (it.erp_item ?? "").split("@");
    row.getCell("A").value = run.docket_no; row.getCell("B").value = new Date(`${baseDateOf(it)}T00:00:00Z`); row.getCell("C").value = (code ?? "").trim(); row.getCell("D").value = (name ?? "").trim();
    for (const [c, kg] of placed[i]) {
      const g = cols.find((x) => x.col === c)!;
      const b = blocks.find((x) => layerKey(x.layer) === layerKey(g.group)) ?? blocks.find((x) => layerKey(g.group).includes(layerKey(x.layer)) || layerKey(x.layer).includes(layerKey(g.group)));
      if (!b) continue;
      if (row.getCell(b.col).value) continue; // one RM per layer block; a second one of the same layer is in the AUTO tab
      row.getCell(b.col).value = g.name;
      row.getCell(b.col + 1).value = rate.get(c) ?? null;
      row.getCell(b.col + 2).value = kg;
      const rc = s1.getColumn(b.col + 1).letter, wc = s1.getColumn(b.col + 2).letter;
      row.getCell(b.col + 3).value = { formula: `${rc}${r}*${wc}${r}` };
    }
    const hdr = (label: RegExp) => { for (let c = 70; c <= 104; c++) { const v = s1.getRow(1).getCell(c).value; if (v != null && label.test(String(v))) return c; } return 0; };
    const put = (label: RegExp, v: ExcelJS.CellValue, fmt?: string) => { const c = hdr(label); if (c) { row.getCell(c).value = v; if (fmt) row.getCell(c).numFmt = fmt; } };
    put(/^Drum Cost Per KM$/i, n(it.drum_cost), MONEY);
    put(/^FIRM %$/i, p.extra, PCT); put(/^MFG%$/i, p.mfg, PCT); put(/^PROF%$/i, p.prof, PCT);
    put(/^Intt %$/i, p.intt, PCT); put(/^insp%$/i, p.insp, PCT); put(/^TTR CHARGES%$/i, p.ttr, PCT);
    put(/^Freight Per KM$/i, n(it.freight), MONEY); put(/^GST %$/i, p.gst, PCT);
    put(/^QTY$/i, n(it.qty)); put(/^Unit$/i, it.unit ?? "KMS");
    put(/^EX-Works Per KM$/i, { formula: `'${AUTO}'!E${first + i}` }, MONEY);
    put(/^Total RM Cost$/i, { formula: `'${AUTO}'!CL${first + i}` }, MONEY);
  });

  const nt = wb.addWorksheet("NOTES (AI)");
  nt.getColumn(1).width = 160;
  nt.addRow(["AI costing in the costing team's format. Draft for the costing team's review; nothing here changes the source sheets."]);
  for (const line of notes) nt.addRow([line]);
  // notes per line (shown beside the line, Puja 16-Dec-26) and the docket's own
  const itemNotes = run.items.map((it) => notes.filter((x) => x.startsWith(`${it.it_code}: `)).map((x) => x.slice(it.it_code.length + 2)));
  const docketNotes = notes.filter((x) => !run.items.some((it) => x.startsWith(`${it.it_code}: `)));
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), notes, itemNotes, docketNotes };
}
