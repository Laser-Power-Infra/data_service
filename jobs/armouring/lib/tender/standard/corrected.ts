// The standard CSD as the app gives it (user, 16-Dec-26: correct it on our side, the source file stays as it is): the uploaded PDF with the old
// company name in its title block covered and "LASER POWER & INFRA LIMITED" written there. title-block.json has the place of the old name,
// read once from every file: page, x, y, width, height (PDF points) and the angle of the text.
import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";
import placesJson from "./title-block.json" with { type: "json" };

const PLACES = placesJson as unknown as Record<string, [number, number, number, number, number, number]>;
export const COMPANY = "LASER POWER & INFRA LIMITED";

export async function correctTitleBlock(code: string, pdf: Uint8Array): Promise<Uint8Array> {
  const place = PLACES[code];
  if (!place) return pdf;
  const [pageNo, x, y, w, h, angle] = place, upright = angle === 90 || angle === 270;
  const doc = await PDFDocument.load(pdf, { ignoreEncryption: true });
  const page = doc.getPages()[pageNo], font = await doc.embedFont(StandardFonts.HelveticaBold);
  const length = upright ? h : w, depth = upright ? w : h;
  const size = Math.min(depth * 0.8, length / font.widthOfTextAtSize(COMPANY, 1));
  page.drawRectangle({ x, y, width: w, height: h, color: rgb(1, 1, 1) });
  const half = font.widthOfTextAtSize(COMPANY, size) / 2, drop = size * 0.36, cx = x + w / 2, cy = y + h / 2;
  const at = { 0: [cx - half, cy - drop], 90: [cx + drop, cy - half], 180: [cx + half, cy + drop], 270: [cx - drop, cy + half] }[angle] ?? [cx - half, cy - drop];
  page.drawText(COMPANY, { x: at[0], y: at[1], size, font, rotate: degrees(angle) });
  return doc.save();
}
