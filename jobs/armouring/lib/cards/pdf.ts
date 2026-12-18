import { crc32 } from "node:zlib";
import chromium from "@sparticuz/chromium";
import puppeteer, { type Browser } from "puppeteer-core";

// Card PDFs: headless Chrome prints the card page itself (its A4 landscape print CSS), so the PDF is the card as shown.
// CHROME_PATH = a local Chrome (Windows dev); unset = the serverless Chromium of @sparticuz/chromium (Vercel).
const launch = async () =>
  puppeteer.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH, headless: true } : { args: chromium.args, executablePath: await chromium.executablePath(), headless: true },
  );

// One Chrome for every download, kept open: launching one per request was slow, and many presses at once crashed the server.
let shared: Promise<Browser> | null = null;
export async function browser() {
  const b = await (shared ??= launch().catch((e) => ((shared = null), Promise.reject(e))));
  if (b.connected) return b;
  shared = null;
  return browser();
}

// At most this many card pages print at once, across all requests: serverless Chromium has little memory.
const MAX_PAGES = Number(process.env.PDF_PAGES) || 6;
let running = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>) {
  if (running >= MAX_PAGES) await new Promise<void>((r) => waiting.push(r));
  else running++;
  try {
    return await fn();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** The page at `url` as PDF bytes; throws when the page does not answer 200. */
export const printPdf = (url: string) =>
  slot(async () => {
    const page = await (await browser()).newPage();
    try {
      // Card pages are server-rendered: "load" + fonts is enough, networkidle0 added half a second idle wait per page.
      const res = await page.goto(url, { waitUntil: "load", timeout: 45_000 });
      if (!res?.ok()) throw new Error(`Card page answered ${res?.status()}: ${url}`);
      await page.evaluate(() => document.fonts.ready);
      return await page.pdf({ preferCSSPageSize: true, printBackground: true });
    } finally {
      await page.close();
    }
  });

/** A self-contained HTML page (no scripts, no files of its own) as an A4 PDF; its own @page size (landscape) wins. */
export const htmlPdf = (html: string) =>
  slot(async () => {
    const page = await (await browser()).newPage();
    try {
      await page.setContent(html, { waitUntil: "load" });
      return await page.pdf({ format: "A4", preferCSSPageSize: true, printBackground: true, margin: { top: "10mm", bottom: "10mm" } });
    } finally {
      await page.close();
    }
  });

/** Content-Disposition for a download: ASCII name plus the exact UTF-8 name. */
export const attachment = (name: string) => `attachment; filename="${name.replace(/[^\w.-]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

/** A zip of the files as stored (PDFs are compressed already); folders come from the "/" in the names. */
export function zip(files: { name: string; data: Uint8Array }[], at = new Date()) {
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
  const date = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8");
    const crc = crc32(f.data);
    // Shared fields of both headers: version 2.0, UTF-8 names (bit 11), stored (method 0), DOS time and date, sizes.
    const common = (b: Buffer, at: number) => {
      b.writeUInt16LE(20, at);
      b.writeUInt16LE(0x0800, at + 2);
      b.writeUInt16LE(0, at + 4);
      b.writeUInt16LE(time, at + 6);
      b.writeUInt16LE(date, at + 8);
      b.writeUInt32LE(crc, at + 10);
      b.writeUInt32LE(f.data.length, at + 14);
      b.writeUInt32LE(f.data.length, at + 18);
      b.writeUInt16LE(name.length, at + 22);
    };
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    common(local, 4);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    common(dir, 6);
    dir.writeUInt32LE(offset, 42);
    locals.push(local, name, Buffer.from(f.data));
    central.push(dir, name);
    offset += local.length + name.length + f.data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}
