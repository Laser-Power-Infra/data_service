// Card No. 3 layout, Part 3: the Drum Assembly card (3_KGP_Drum_Assembly_Card_No3, 08-Dec-26). Front pages: the
// actions, the card's figures and the size-wise table; then the drums to assemble day by day. Every figure is a stored
// drum row of the issue (card_drum_need / card_drum_assembly / card_drum_stock); names and source texts come from R2.
import { getDrums } from "../data.ts";
import { codeOf } from "../sheet.ts";
import { addDays, esc, TO_CONFIRM, two, type Action } from "./html.ts";
import type { Model } from "./model.ts";
import { actionPanel, actionRef, b, C3, chunk, dd, doc, h2, periodText, table, td, tr, type Col, type PageHead } from "./no3.ts";

/** The stored drum rows of one issue, as `getDrums` reads them. */
export type DrumInput = Awaited<ReturnType<typeof getDrums>>;
export const loadDrumInput = (db: Parameters<typeof getDrums>[0], issueId: number): Promise<DrumInput> => getDrums(db, issueId);

/** Rows on a sheet, close to the issued card. */
const SIZE_ROWS_P1 = 5, SIZE_ROWS = 30, DAY_ROWS_P1 = 18, DAY_ROWS = 22;
/** `flangesFrom` of a drum whose flanges are all at Kharagpur (lib/cards/drums.ts, heldUp). */
const KGP_STOCK = "Kharagpur stock";
const TBC = b(TO_CONFIRM, "co");
const r = (v: unknown, bold = "") => td(bold ? b(v, bold === "b" ? "" : bold) : esc(v), "r");
const sum = <T>(list: T[], f: (x: T) => number) => list.reduce((s, x) => s + f(x), 0);
/** "DRUM - 43 X 15 X 28 X 2.25" over its drum code. */
const sizeCell = (x: { drumSize: string; drumCode: string | null }, bold = false) => `${bold ? b(x.drumSize) : esc(x.drumSize)}${x.drumCode ? `<br>${esc(x.drumCode)}` : ""}`;

export function renderDrumAssembly3(m: Model, { need, assembly, stock }: DrumInput): string {
  const who = m.owner("DRUM_ASSEMBLE");
  const flangeWho = m.owner("FLANGE_SHORT");
  const sizeWho = m.owner("DRUM_SIZE_FILL");
  const short = m.label("action:FLANGE_SHORT", "Flanges short at Kharagpur");
  const confirm = m.label("action:FLANGE_CONFIRM", "Flange stock – to confirm");
  const stockBasis = m.label("format:drumStockBasis", TO_CONFIRM);
  const rule = m.label("format:drumReadyRule");
  const today = dd(m.d0), tomorrow = dd(addDays(m.d0, 1));

  // An order with no drum in the RM Requirement sheet is stored as one need row of 0 drums; its drum size holds the text to print.
  const unknown = need.filter((x) => x.drumsNeeded === 0);
  const stockOf = new Map(stock.map((s) => [s.drumCode, s]));
  const sizes = [...Map.groupBy(need.filter((x) => x.drumsNeeded > 0), codeOf)].map(([code, rows]) => {
    const toAssemble = sum(rows, (x) => x.toAssemble);
    const flanges = sum(assembly.filter((a) => codeOf(a) === code), (a) => a.flangesNeeded);
    const kgp = stockOf.get(code)?.flangesKgp ?? null;
    return { drumSize: rows[0].drumSize, drumCode: rows[0].drumCode, needed: sum(rows, (x) => x.drumsNeeded), fromStock: sum(rows, (x) => x.fromStock), toAssemble, flanges, kgp };
  });
  const total = { needed: sum(sizes, (s) => s.needed), fromStock: sum(sizes, (s) => s.fromStock), toAssemble: sum(sizes, (s) => s.toAssemble), flanges: sum(sizes, (s) => s.flanges) };
  const late = sum(assembly.filter((a) => a.was), (a) => a.drums);
  const held = sum(assembly.filter((a) => a.flangesFrom !== KGP_STOCK), (a) => a.drums);

  const lateAction: Action[] = late ? [{ item: `LATE · ${late} drums`, action: m.label("action:DRUM_LATE", "Assemble first"), who, by: today }] : [];
  const actions: Action[] = [
    ...lateAction,
    ...sizes.filter((s) => s.kgp !== null && s.flanges > s.kgp).map((s) => ({ item: `${s.drumSize} · ${s.flanges - s.kgp!} flanges`, action: short, who: flangeWho, by: tomorrow })),
    ...sizes.filter((s) => s.kgp === null && s.toAssemble > 0).map((s) => ({ item: `${s.drumSize} · ${s.toAssemble} drums`, action: confirm, who, by: tomorrow })),
    ...(sizes.length ? [{ item: "Drum stock", action: `${m.label("action:DRUM_STOCK_CONFIRM", "Confirm physical stock")} · ${stockBasis}`, who, by: tomorrow }] : []),
    ...unknown.map((x) => ({ item: x.prodOrder, action: x.drumSize, who: sizeWho, by: tomorrow })),
  ];

  const info = table(
    [{ head: "", w: 29.5 }, { head: "", w: 70.5 }],
    ([
      ["Card period", esc(periodText(m))],
      ["Drum size source", esc(m.label("format:drumSizeSource", TO_CONFIRM))],
      ["Stock basis", esc(stockBasis)],
      ["Drums needed", b(total.needed)],
      ["From stock", b(total.fromStock)],
      ["To assemble", `${b(total.toAssemble, "co")} · flanges ${total.flanges}`],
      ["Held up", b(held, "cr")],
      ["LATE", b(late, "cr")],
    ] as const).map(([k, v]) => tr([td(b(k), "", `background:${C3.total}`), td(v)])),
    "--hh:0pt;--fs:8.25pt;--pv:1.43pt",
  );

  const SIZE_COLS: Col[] = [{ head: "Drum size", w: 35.5 }, { head: "Needed", w: 8.9, cls: "r" }, { head: "From stock", w: 11.7, cls: "r" }, { head: "To assemble", w: 12, cls: "r" }, { head: "Flanges needed", w: 14.6, cls: "r" }, { head: "Flanges at Kharagpur", w: 17.3, cls: "r" }];
  const sizeRows = [
    ...sizes.map((s) => tr([td(sizeCell(s, true)), r(s.needed), r(s.fromStock), r(s.toAssemble, s.toAssemble ? "co" : ""), r(s.flanges), s.kgp === null ? td(TBC, "r") : r(s.kgp)])),
    ...(sizes.length ? [tr([td(b("Total")), r(total.needed, "b"), r(total.fromStock, "b"), r(total.toAssemble, "b"), r(total.flanges, "b"), td("")], `background:${C3.total}`)] : []),
  ];
  const sizeTable = (rows: string[]) => table(SIZE_COLS, rows, "--va:middle;--fs:8.25pt;--hfs:9pt;--hh:18.75pt");

  // MC and quantity of an order come from the issue's plan rows: the drum rows hold neither.
  const jobsOf = Map.groupBy(m.d.jobs, (j) => j.prodOrder);
  const mc = (po: string) => jobsOf.get(po)?.[0]?.mc ?? "";
  const orderCell = (po: string) => `${esc(po)}${mc(po) ? `<br>${esc(mc(po))}` : ""}`;
  // The quantity that goes on drums: the outer sheath or bare-conductor (drum-fed) rows of the order.
  const drumQty = (po: string) => {
    const rows = (jobsOf.get(po) ?? []).filter((j) => j.feedStatus === "drum" || /outer sheath/i.test(j.sizeCore));
    return rows.length ? `${two(sum(rows, (j) => j.qty))} ${rows[0].unit}` : null;
  };
  const unknownTable = unknown.length
    ? h2("Drum size not known") +
      table(
        [{ head: "Production order · MC", w: 16.9 }, { head: "Party · item", w: 32.7 }, { head: "Qty", w: 10.4, cls: "r" }, { head: "Drum size", w: 40 }],
        unknown.map((x) => { const q = drumQty(x.prodOrder); return tr([td(orderCell(x.prodOrder)), td(esc(x.partyCable)), q ? r(q) : td(TBC, "r"), td(b(x.drumSize, "co"))]); }),
        "--va:middle;--fs:8.25pt;--hfs:9pt;--hh:18.75pt",
      )
    : "";

  // Day by day: the drum need row of the same order and day tells the machine of a bare-conductor drum (note "Skip 8: …").
  const noteOf = new Map(need.map((x) => [`${x.prodOrder}|${x.usedOn}`, x.note]));
  const usedOn = (a: DrumInput["assembly"][number]) => `${/^(.+?): /.exec(noteOf.get(`${a.prodOrder}|${a.usedOn}`) ?? "")?.[1] ?? "Outer sheath"} · ${dd(a.usedOn)}`;
  const BOX = `<span class="cb" style="width:9pt;height:9pt;border-color:${C3.navy}"></span>`;
  const DAY_COLS: Col[] = [{ head: "Drum size", w: 18.5 }, { head: "To assemble", w: 8, cls: "r" }, { head: "Ready by", w: 10.5 }, { head: "Production order · MC", w: 12.5 }, { head: "Party · item", w: 18.9 }, { head: "Used on", w: 12 }, { head: "Flanges from", w: 15 }, { head: "Done", w: 4.6, cls: "c" }];
  const dayRows = [...Map.groupBy(assembly, (a) => (a.was ? "LATE" : dd(a.assembleBy)))].flatMap(([day, rows]) => [
    tr([`<td colspan="${DAY_COLS.length}">${b(day, "cn")}</td>`], `background:${C3.total}`),
    ...rows.map((a) =>
      tr([
        td(sizeCell(a)), r(a.drums, "b"), td(a.was ? `${b("LATE", "cr")} · ${dd(a.was)}` : dd(a.assembleBy)), td(orderCell(a.prodOrder)), td(esc(a.partyCable)), td(esc(usedOn(a))),
        td(a.flangesFrom === KGP_STOCK ? esc(a.flangesFrom) : b(/^(to confirm|not in)/i.test(a.flangesFrom) ? confirm : short, "co")), td(BOX, "c"),
      ]),
    ),
  ]);
  const dayTable = (rows: string[]) => table(DAY_COLS, rows, "--va:middle;--fs:7.87pt;--hfs:7.87pt;--hh:26.25pt;--pv:2.19pt;--ph:2.9pt");

  const front = [
    actionPanel(actions) + info + h2("Size-wise") + sizeTable(sizeRows.slice(0, SIZE_ROWS_P1)),
    ...(sizeRows.length > SIZE_ROWS_P1 || unknown.length
      ? chunk(sizeRows.slice(SIZE_ROWS_P1), SIZE_ROWS).map((rows, i, all) => actionRef(1) + (rows.length ? h2("Size-wise (continued)") + sizeTable(rows) : "") + (i === all.length - 1 ? unknownTable : ""))
      : []),
  ];
  const dayPage = front.length + 1;
  const days = dayRows.length
    ? [actionPanel(lateAction) + dayTable(dayRows.slice(0, DAY_ROWS_P1)), ...(dayRows.length > DAY_ROWS_P1 ? chunk(dayRows.slice(DAY_ROWS_P1), DAY_ROWS).map((rows) => actionRef(dayPage) + dayTable(rows)) : [])]
    : [];

  const head: PageHead = { orient: "port", left: "Drum Assembly", forWho: `${m.owner("ASSEMBLE_FG_DRUM")} · ${who}`, title: "Drum Assembly", sub: [periodText(m), rule].filter(Boolean).join(" · "), label: `FOR ACTION – ${who}` };
  return doc(m, "Drum Assembly", head, [...front, ...days.map((body) => ({ head: { title: "Drum Assembly – day by day" }, body }))]);
}

/** For scripts: the card of a stored issue. */
export const renderDrumAssembly3Db = async (m: Model, db: Parameters<typeof getDrums>[0]) => renderDrumAssembly3(m, await loadDrumInput(db, m.issue.id));
