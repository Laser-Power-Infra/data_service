// The Real GTP side of the preview window on the Enquiry desk (app/enquiry/_gtp-preview.tsx, app/api/gtp/preview), user 14-Dec-26.
// The file is read from Smartsheet by our server and shown from our own origin: a PDF or an image as it is, a .docx as
// simple HTML made here. Nothing is sent to an outside viewer. The download is passed in, so tests need no network.
import JSZip from "jszip";
import { extractText } from "unpdf";
import { looseText } from "./read-any.ts";
import { isSheetFile, xlsxBody } from "./xlsx.ts";

/** A Vercel function answers with 4.5 MB at most; a file above this is offered as a download instead. */
export const PREVIEW_MAX_BYTES = 4 * 1024 * 1024;
/** A .docx is answered as HTML, far smaller than the file (its pictures are left out), so more may be read. */
export const DOCX_MAX_BYTES = 20 * 1024 * 1024;

// By the file name's ending only, never by what Smartsheet says the type is. No SVG, no HTML: those would be script on our origin.
const SHOWN_AS: Record<string, string> = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

export type Preview = { status: number; error: string } | { html: string } | { type: string; bytes: Uint8Array };

const TOO_LARGE = { status: 413, error: "This file is too large to preview here. Download it to open it." };

/** What the preview of one Real GTP file is. `load` reads the file, or gives null when it is larger than the limit it is handed. */
export async function realPreview(name: string, load: (maxBytes: number) => Promise<Uint8Array | null>): Promise<Preview> {
  const ext = /\.([a-z0-9]+)$/i.exec(name.trim())?.[1].toLowerCase() ?? "";
  const type = Object.hasOwn(SHOWN_AS, ext) ? SHOWN_AS[ext] : null;
  const excel = isSheetFile(name);
  // A PDF too large to send as it is is shown as its text (user, 15-Dec-26), so it is read up to the larger limit.
  const bytes = await load(type && ext !== "pdf" ? PREVIEW_MAX_BYTES : DOCX_MAX_BYTES);
  if (!bytes) return TOO_LARGE;
  if (type && bytes.length <= PREVIEW_MAX_BYTES) return { type, bytes };
  let html: string;
  try {
    if (excel) html = page(xlsxBody(bytes));
    else if (ext === "docx") html = await docxToHtml(bytes);
    else {
      // Any other file (user, 15-Dec-26): its readable text, escaped, so even an .svg or .html is shown as text and never runs.
      const text = (ext === "pdf" ? (await extractText(bytes)).text.join("\n\n") : await looseText(name, bytes)).trim();
      if (!text) return { status: 422, error: "No readable text was found in this file. Download it to open it." };
      html = page(`<p><i>The text of this file, as read here: its layout is not kept. Download it to see it as it is.</i></p><pre style="white-space:pre-wrap">${esc(text)}</pre>`);
    }
  } catch {
    return { status: 422, error: `This ${excel ? "Excel " : ext === "docx" ? "Word " : ""}file could not be read. Download it to open it.` };
  }
  return Buffer.byteLength(html) > PREVIEW_MAX_BYTES ? TOO_LARGE : { html };
}

/** The body of a download, or null when it is larger than `max` (by its Content-Length, or found while reading). */
export async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  if (Number(res.headers.get("Content-Length") ?? 0) > max) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  for (let r = await reader?.read(); r && !r.done; r = await reader!.read()) {
    size += r.value.length;
    if (size > max) {
      await reader!.cancel();
      return null;
    }
    chunks.push(r.value);
  }
  return Buffer.concat(chunks);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const XML_ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
/** XML text to plain text; it is escaped again for HTML where it is written. */
const unxml = (s: string) =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, word) => {
    if (word) return XML_ENTITY[word] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

type Cell = { html: string; text: string; span: number; merge: "" | "restart" | "cont" };
type Table = { rows: Cell[][]; row: Cell[]; cell: Cell | null };
/** The document's top-level pieces in order, as plain text: a paragraph, or a table (cells with their span and vertical merge). */
export type DocxCell = Pick<Cell, "text" | "span" | "merge">;
export type DocxBlock = { text: string } | { rows: DocxCell[][] };

const PAGE_STYLE =
  "body{font:13px/1.45 system-ui,sans-serif;color:#111;background:#fff;margin:16px}h2,h3,h4,h5,h6{margin:14px 0 6px}h2{font-size:17px}h3{font-size:15px}h4,h5,h6{font-size:13px}" +
  "p{margin:0 0 6px}table{border-collapse:collapse;margin:8px 0 14px;width:100%}td{border:1px solid #888;padding:3px 6px;vertical-align:top}td p:last-child{margin:0}";

/**
 * A .docx as one safe HTML page: headings, paragraphs (bold kept) and tables with merged cells. Every piece of text is
 * escaped and no attribute comes from the file, so nothing in it can run or load anything.
 * shortcut: list numbers, pictures, headers, footers, footnotes, fonts, colours and column widths are not shown; the
 * download is the real document. Move to a full converter only if people need to read those here.
 */
export async function docxToHtml(docx: Uint8Array): Promise<string> {
  return page((await readDocx(docx)).body);
}

/** The one page both kinds of file are shown in: nothing in it can run or load anything. */
function page(body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>${PAGE_STYLE}</style></head><body>${body}</body></html>`;
}

/** The same reading as plain text, for the comparison with the AUTO GTP (lib/gtp/compare.ts). A table inside a cell is left out. */
export const docxBlocks = async (docx: Uint8Array): Promise<DocxBlock[]> => (await readDocx(docx)).blocks;

async function readDocx(docx: Uint8Array): Promise<{ body: string; blocks: DocxBlock[] }> {
  const entry = (await JSZip.loadAsync(docx)).file("word/document.xml");
  if (!entry) throw new Error("Not a Word document");
  // The unpacked size as the zip states it (not in jszip's types): a small file must not unpack into gigabytes.
  if (((entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0) > 50 * 1024 * 1024) throw new Error("Too large");
  const xml = await entry.async("string");

  let root = "";
  const blocks: DocxBlock[] = [];
  const tables: Table[] = []; // the open tables, innermost last
  let para: { html: string; text: string; style: string } | null = null;
  let inRun = false; // w:tab is also a tab stop in the paragraph's settings: only one inside a run is text
  let bold = false;
  let inText = false;
  let skip = 0; // inside mc:Fallback: the same content again, for old Word

  const write = (html: string) => {
    const t = tables.at(-1);
    if (!t) root += html;
    else if (t.cell) t.cell.html += html; // anything between the cells of a table is not content
  };
  const endPara = () => {
    if (!para) return;
    const heading = Number(/^heading\s*(\d)$/i.exec(para.style)?.[1] ?? 0); // the style ids Word gives its own headings
    const tag = /^title$/i.test(para.style) ? "h2" : heading ? `h${Math.min(heading + 2, 6)}` : "p";
    if (para.html) write(`<${tag}>${para.html}</${tag}>`);
    const cell = tables.at(-1)?.cell;
    if (cell) cell.text += (cell.text && "\n") + para.text;
    else if (!tables.length && para.text.trim()) blocks.push({ text: para.text });
    para = null;
  };
  const endTable = (t: Table) => {
    let html = "<table>";
    t.rows.forEach((row, r) => {
      html += "<tr>";
      let col = 0;
      for (const cell of row) {
        const at = col;
        col += cell.span;
        if (cell.merge === "cont") continue; // covered by the cell above
        let down = 1;
        if (cell.merge === "restart") {
          const continues = (below: Cell[]) => {
            let c = 0;
            for (const x of below) {
              if (c === at) return x.merge === "cont";
              c += x.span;
            }
            return false;
          };
          while (r + down < t.rows.length && continues(t.rows[r + down])) down++;
        }
        html += `<td${cell.span > 1 ? ` colspan="${cell.span}"` : ""}${down > 1 ? ` rowspan="${down}"` : ""}>${cell.html}</td>`;
      }
      html += "</tr>";
    });
    write(html + "</table>");
    if (!tables.length) blocks.push({ rows: t.rows.map((row) => row.map(({ text, span, merge }) => ({ text, span, merge }))) });
  };

  const token = /<(\/?)([\w:.-]+)([^>]*?)(\/?)>|([^<]+)/g; // every tag, or the text between two tags
  for (let m = token.exec(xml); m; m = token.exec(xml)) {
    const [, close, tag, attrs, selfClosed, text] = m;
    if (tag === "mc:Fallback") skip += close ? -1 : selfClosed ? 0 : 1;
    if (skip > 0 || tag === "mc:Fallback") continue;
    if (text !== undefined) {
      if (inText && para) {
        para.html += bold ? `<b>${esc(unxml(text))}</b>` : esc(unxml(text));
        para.text += unxml(text);
      }
      continue;
    }
    const val = /\bw:val="([^"]*)"/.exec(attrs ?? "")?.[1] ?? "";
    const t = tables.at(-1);
    switch (tag) {
      case "w:p":
        endPara(); // also a paragraph inside a paragraph (a text box)
        if (!close && !selfClosed) para = { html: "", text: "", style: "" };
        break;
      case "w:pStyle":
        if (para) para.style = unxml(val);
        break;
      case "w:r":
        inRun = !close && !selfClosed;
        bold = false;
        break;
      case "w:b":
        bold = !close && val !== "0" && val !== "false";
        break;
      case "w:t":
        inText = !close && !selfClosed;
        break;
      case "w:tab":
        if (para && inRun) {
          para.html += " ";
          para.text += " ";
        }
        break;
      case "w:br":
      case "w:cr":
        if (para && inRun) {
          para.html += "<br>";
          para.text += "\n";
        }
        break;
      case "w:tbl":
        endPara();
        if (!close) tables.push({ rows: [], row: [], cell: null });
        else if (t) {
          tables.pop();
          endTable(t);
        }
        break;
      case "w:tr":
        if (t && !close) t.row = [];
        else if (t) t.rows.push(t.row);
        break;
      case "w:tc":
        endPara();
        if (t && !close) t.cell = { html: "", text: "", span: 1, merge: "" };
        else if (t?.cell) {
          t.row.push(t.cell);
          t.cell = null;
        }
        break;
      case "w:gridSpan":
        if (t?.cell) t.cell.span = Math.min(Math.max(Number(val) || 1, 1), 63);
        break;
      case "w:vMerge":
        if (t?.cell) t.cell.merge = val === "restart" ? "restart" : "cont";
        break;
    }
  }
  endPara();
  return { body: root, blocks };
}
