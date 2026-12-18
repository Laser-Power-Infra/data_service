// The Laser drawing sheet (Puja, 16-Dec-26: "the drawing has to have a detailed border, the company logo and the drawing no.; refer an
// old GTP / CSD"): A4 landscape as the tech team's own CSDs (e.g. CSD_ACSR_WOLF_CONDUCTOR, CSD - LV ABC): double border with zone
// marks, the title underlined at the top, the drawing in the middle, and the title block at the bottom right - "ALL DIMENSIONS ARE IN
// MM", product name, NAME / DATE, Designed by / Checked by / Approved by, the company name and logo, the projection symbol, DRG NO.
// (the ERP code), Edition and Sheet.
import { readFileSync } from "node:fs";
import path from "node:path";

let logo: string | null = null;
const logoUri = () => {
  if (logo == null) {
    try { logo = `data:image/jpeg;base64,${readFileSync(path.join(process.cwd(), "templates", "gtp", "laser-logo.jpeg")).toString("base64")}`; }
    catch { logo = ""; }
  }
  return logo;
};
const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export const SHEET = { w: 1123, h: 794 } as const;  // A4 landscape at 96 dpi
/** The area left for the drawing inside the frame (above the title block). */
export const AREA = { x: 60, y: 90, w: 1003, h: 520 } as const;

export interface SheetInfo { title: string; product: string; drgNo: string; date: string; edition?: string; sheet?: string; dims?: boolean }

/** One drawing sheet as SVG, with `body` (SVG elements drawn in sheet coordinates, inside AREA). */
export function drawingSheet(body: string, s: SheetInfo): string {
  const { w, h } = SHEET, o = 18, i = 34;                       // outer and inner border insets
  const ticks = [0.25, 0.5, 0.75].flatMap((f) => [
    `<line x1="${w * f}" y1="${o}" x2="${w * f}" y2="${i}" stroke="#000"/>`, `<line x1="${w * f}" y1="${h - o}" x2="${w * f}" y2="${h - i}" stroke="#000"/>`,
    `<line x1="${o}" y1="${h * f}" x2="${i}" y2="${h * f}" stroke="#000"/>`, `<line x1="${w - o}" y1="${h * f}" x2="${w - i}" y2="${h * f}" stroke="#000"/>`,
  ]).join("");
  // title block: 470 x 150 at the bottom right of the inner frame
  const bx = w - i - 470, by = h - i - 150, bw = 470;
  const row = (y: number) => `<line x1="${bx}" y1="${by + y}" x2="${bx + bw}" y2="${by + y}" stroke="#000"/>`;
  const t = (x: number, y: number, text: string, size = 10, bold = false, anchor = "start") =>
    `<text x="${x}" y="${y}" font-family="Arial" font-size="${size}"${bold ? ' font-weight="bold"' : ""} text-anchor="${anchor}">${esc(text)}</text>`;
  const block = `
    <rect x="${bx}" y="${by}" width="${bw}" height="150" fill="#fff" stroke="#000" stroke-width="1.2"/>
    ${row(16)}${t(bx + bw / 2, by + 12, s.dims === false ? "NOT TO SCALE - MATERIALS AND PARAMETERS ONLY" : "ALL DIMENSIONS ARE IN MM", 9, false, "middle")}
    <line x1="${bx + 160}" y1="${by + 16}" x2="${bx + 160}" y2="${by + 86}" stroke="#000"/>
    ${t(bx + 6, by + 30, "Product name-", 10, true)}
    <foreignObject x="${bx + 6}" y="${by + 34}" width="150" height="50"><div xmlns="http://www.w3.org/1999/xhtml" style="font:9px Arial;line-height:11px;text-decoration:underline">${esc(s.product)}</div></foreignObject>
    <line x1="${bx + 270}" y1="${by + 16}" x2="${bx + 270}" y2="${by + 72}" stroke="#000"/><line x1="${bx + 370}" y1="${by + 16}" x2="${bx + 370}" y2="${by + 72}" stroke="#000"/>
    ${t(bx + 275, by + 28, "NAME", 9)}${t(bx + 375, by + 28, "DATE", 9)}
    <line x1="${bx + 160}" y1="${by + 30}" x2="${bx + bw}" y2="${by + 30}" stroke="#000"/>
    ${["Designed by-", "Checked by-", "Approved by-"].map((x, k) => `${t(bx + 165, by + 41 + k * 14, x, 9)}<line x1="${bx + 160}" y1="${by + 44 + k * 14}" x2="${bx + bw}" y2="${by + 44 + k * 14}" stroke="#000"/>`).join("")}
    ${t(bx + 375, by + 41, s.date, 9)}
    ${logoUri() ? `<image href="${logoUri()}" x="${bx + 168}" y="${by + 76}" width="74" height="30" preserveAspectRatio="xMidYMid meet"/>` : ""}
    ${t(bx + 250, by + 96, "LASER POWER & INFRA LIMITED", 11, true)}
    ${row(110)}
    <line x1="${bx + 60}" y1="${by + 110}" x2="${bx + 60}" y2="${by + 150}" stroke="#000"/><line x1="${bx + 330}" y1="${by + 110}" x2="${bx + 330}" y2="${by + 150}" stroke="#000"/>
    <circle cx="${bx + 20}" cy="${by + 130}" r="7" fill="none" stroke="#000"/><circle cx="${bx + 20}" cy="${by + 130}" r="3" fill="none" stroke="#000"/>
    <line x1="${bx + 8}" y1="${by + 130}" x2="${bx + 32}" y2="${by + 130}" stroke="#000"/><path d="M${bx + 38},${by + 124} L${bx + 54},${by + 120} L${bx + 54},${by + 140} L${bx + 38},${by + 136} Z" fill="none" stroke="#000"/>
    ${t(bx + 66, by + 124, "DRG NO. -", 10)}${t(bx + 195, by + 142, s.drgNo || "-", 11, true, "middle")}
    ${t(bx + 336, by + 124, `Edition-  ${s.edition ?? "01"}`, 10)}<line x1="${bx + 330}" y1="${by + 130}" x2="${bx + bw}" y2="${by + 130}" stroke="#000"/>${t(bx + 336, by + 144, `Sheet-  ${s.sheet ?? "01"}`, 10)}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" style="background:#fff">
  <rect x="${o}" y="${o}" width="${w - 2 * o}" height="${h - 2 * o}" fill="none" stroke="#000" stroke-width="1"/>
  <rect x="${i}" y="${i}" width="${w - 2 * i}" height="${h - 2 * i}" fill="none" stroke="#000" stroke-width="1.6"/>${ticks}
  <text x="${AREA.x + 120}" y="${i + 36}" font-family="Arial" font-size="20" text-decoration="underline">${esc(s.title)}</text>
  ${body}${block}</svg>`;
}

/** Place a drawn SVG (its own viewBox) inside the sheet's drawing area, scaled to fit and centred. */
export function fitInto(svg: string, area: { x: number; y: number; w: number; h: number } = AREA): string {
  return svg.replace(/<svg\b([^>]*)>/, (_m, attrs: string) =>
    `<svg${attrs.replace(/\s(width|height|x|y)="[^"]*"/g, "")} x="${area.x}" y="${area.y}" width="${area.w}" height="${area.h}" preserveAspectRatio="xMidYMid meet">`);
}
