// Kharagpur HT core sent to Poly Park by transfer challan (Puja, 12-Dec-26): the ERP STOCK TRANSFER tab of the ERP
// dump sheet (TENDER DUMP, already read by the tender sync), rows From Place KHA → To Place DHU whose item is an HT
// core ("… CORE INSULATED …"). Read only. The challan carries no production order, so core is matched by item name
// (the SFG insulation item of the order). Stored by `npm run sync:polypark`; the HT plan reads what was stored.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { batchGet } from "../sheets/client.ts";

export const PP_KGP_TRANSFERS = "pp_kgp_transfers";
/** The ERP dump sheet (lib/tender/sync/sheets.config.json, TENDER_DUMP) and its tab. */
export const ERP_DUMP_SHEET = "1N0JX5fOqta71lKGA99iOz9OZ66MtQOn7dlGxhqtzR4w";
export const STOCK_TRANSFER_TAB = "STOCK TRANSFER";

export type CoreTransfer = { km: number; rows: number; last: { voucher: string; date: string } };
export type KgpTransfers = { readAt: string | null; items: Record<string, CoreTransfer>; lastError: string | null; lastTry: string };

const cell = (v: unknown) => String(v ?? "").trim();
/** Sheets gives a date as a serial number, or text such as "11-dec-2026". */
const isoDate = (v: unknown) => {
  if (typeof v === "number") return new Date(Date.UTC(1899, 11, 30) + v * 864e5).toISOString().slice(0, 10);
  const d = new Date(`${cell(v)} UTC`);
  return Number.isNaN(d.getTime()) ? cell(v) : d.toISOString().slice(0, 10);
};

/** Columns of the tab as checked on 12-Dec-26 (header row 1). */
const COL = { voucher: "Voucher No.", date: "Voucher Date", item: "Item Name", from: "From Place", to: "To Place", qty: "Qty Issued" } as const;

/** Per HT core item: core km sent from Kharagpur to Poly Park, and the latest challan. */
export function parseTransfers(rows: unknown[][]): Record<string, CoreTransfer> {
  const head = (rows[0] ?? []).map(cell);
  const at = Object.fromEntries(Object.entries(COL).map(([k, h]) => [k, head.indexOf(h)])) as Record<keyof typeof COL, number>;
  const missing = Object.entries(at).filter(([, i]) => i < 0).map(([k]) => COL[k as keyof typeof COL]);
  if (missing.length) throw new Error(`${STOCK_TRANSFER_TAB}: column not found: ${missing.join(", ")}`);
  const out: Record<string, CoreTransfer> = {};
  for (const r of rows.slice(1)) {
    if (cell(r[at.from]).toUpperCase() !== "KHA" || cell(r[at.to]).toUpperCase() !== "DHU") continue;
    const item = cell(r[at.item]);
    if (!/CORE INSULATED/i.test(item)) continue;
    const km = Number(r[at.qty]);
    if (!Number.isFinite(km) || km <= 0) continue;
    const date = isoDate(r[at.date]);
    const e = (out[item] ??= { km: 0, rows: 0, last: { voucher: cell(r[at.voucher]), date } });
    e.km = Math.round((e.km + km) * 1000) / 1000;
    e.rows++;
    if (date >= e.last.date) e.last = { voucher: cell(r[at.voucher]), date };
  }
  return out;
}

/** Reads the tab and stores it; on a failed read the transfers read last stay, with the error. */
export async function syncKgpTransfers(db: Pick<PrismaClient, "setting">, now = new Date()) {
  const prev = (await db.setting.findUnique({ where: { key: PP_KGP_TRANSFERS } }))?.value as KgpTransfers | undefined;
  let value: KgpTransfers;
  try {
    const [rows] = await batchGet(ERP_DUMP_SHEET, [`'${STOCK_TRANSFER_TAB}'!A1:P`]);
    value = { readAt: now.toISOString(), items: parseTransfers(rows), lastError: null, lastTry: now.toISOString() };
  } catch (e) {
    value = { readAt: prev?.readAt ?? null, items: prev?.items ?? {}, lastError: (e as Error).message.slice(0, 300), lastTry: now.toISOString() };
  }
  const json = JSON.parse(JSON.stringify(value));
  await db.setting.upsert({
    where: { key: PP_KGP_TRANSFERS },
    create: { key: PP_KGP_TRANSFERS, value: json, description: "Kharagpur HT core sent to Poly Park (ERP STOCK TRANSFER, KHA → DHU, per core item)", updatedBy: "sync" },
    update: { value: json, updatedBy: "sync" },
  });
  return { items: Object.keys(value.items).length, km: Math.round(Object.values(value.items).reduce((s, x) => s + x.km, 0)), error: value.lastError };
}
