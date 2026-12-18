// An Excel Real GTP for the preview window and the comparison (user, 15-Dec-26): each sheet's cells as the same blocks a
// Word file gives (lib/gtp/preview.ts DocxBlock), so the row reader of lib/gtp/compare.ts and the preview serve both.
// A sheet is cut into tables at its empty rows; a row holding one filled cell above a table is that table's heading.
// shortcut: cell text as Excel shows it; colours, widths, pictures, charts and hidden rows are not carried. The download is the real file.
import * as XLSX from "xlsx";
import type { DocxBlock } from "./preview.ts";

/** A sheet larger than this is cut off (and said so in the preview): a GTP is a few hundred rows. */
const MAX_ROWS = 3000;
const MAX_COLS = 60;

type Cell = { text: string; colspan: number; rowspan: number; covered: "" | "left" | "above" };
type Piece = { text: string } | { rows: Cell[][] };

const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function pieces(file: Uint8Array): Piece[] {
  const book = XLSX.read(file, { type: "array", cellFormula: false, cellHTML: false, cellStyles: false });
  const out: Piece[] = [];
  for (const name of book.SheetNames) {
    const ws = book.Sheets[name];
    if (!ws?.["!ref"]) continue;
    const ref = XLSX.utils.decode_range(ws["!ref"]);
    const lastRow = Math.min(ref.e.r, MAX_ROWS - 1), lastCol = Math.min(ref.e.c, MAX_COLS - 1);
    const sheet: Cell[][] = [];
    for (let r = 0; r <= lastRow; r++) {
      const row: Cell[] = [];
      for (let c = 0; c <= lastCol; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })] as { w?: string; v?: unknown } | undefined;
        row.push({ text: clean(cell?.w ?? cell?.v), colspan: 1, rowspan: 1, covered: "" });
      }
      sheet.push(row);
    }
    for (const m of (ws["!merges"] ?? []) as XLSX.Range[]) {
      const master = sheet[m.s.r]?.[m.s.c];
      if (!master) continue;
      master.colspan = Math.min(m.e.c, lastCol) - m.s.c + 1;
      master.rowspan = Math.min(m.e.r, lastRow) - m.s.r + 1;
      for (let r = m.s.r; r <= Math.min(m.e.r, lastRow); r++)
        for (let c = m.s.c; c <= Math.min(m.e.c, lastCol); c++)
          if (r !== m.s.r || c !== m.s.c) sheet[r][c] = { text: master.text, colspan: 1, rowspan: 1, covered: r === m.s.r ? "left" : "above" };
    }
    if (book.SheetNames.length > 1) out.push({ text: name });
    let table: Cell[][] = [];
    const flush = () => {
      if (!table.length) return;
      // columns nothing in this table uses are dropped, the same ones in every row
      const used = table[0].map((_, c) => table.some((row) => row[c].text));
      out.push({ rows: table.map((row) => row.filter((_, c) => used[c])) });
      table = [];
    };
    for (const row of sheet) {
      const filled = row.filter((c) => c.text && !c.covered);
      if (!row.some((c) => c.text)) flush();
      else if (!table.length && filled.length === 1 && !row.some((c) => c.covered === "above")) out.push({ text: filled[0].text });
      else table.push(row);
    }
    flush();
    if (ref.e.r > lastRow) out.push({ text: `Only the first ${MAX_ROWS} rows of this sheet are shown.` });
  }
  return out;
}

/** For the comparison: a cell merged across columns repeats its text, one merged downwards continues the cell above. */
export function xlsxBlocks(file: Uint8Array): DocxBlock[] {
  return pieces(file).map((p) => ("text" in p ? p : { rows: p.rows.map((row) => row.map((c) => ({ text: c.text, span: 1, merge: c.covered === "above" ? ("cont" as const) : ("" as const) }))) }));
}

/** For the preview: headings and tables, every text escaped and no attribute taken from the file. */
export function xlsxBody(file: Uint8Array): string {
  return pieces(file)
    .map((p) =>
      "text" in p
        ? `<h3>${esc(p.text)}</h3>`
        : `<table>${p.rows.map((row) => `<tr>${row.map((c) => (c.covered ? "" : `<td${c.colspan > 1 ? ` colspan="${c.colspan}"` : ""}${c.rowspan > 1 ? ` rowspan="${c.rowspan}"` : ""}>${esc(c.text)}</td>`)).join("")}</tr>`).join("")}</table>`,
    )
    .join("");
}

export const isSheetFile = (name: string) => /\.(xlsx|xlxs|xlsm|xlsb|xls|ods|fods|csv)$/i.test(name.trim()); // what SheetJS reads; "xlxs" is a common misspelling of xlsx
