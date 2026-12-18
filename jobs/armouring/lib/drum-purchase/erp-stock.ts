// ERP stock of drum material at both plants (Puja 12-Dec-26: "refer the ERP stock for both the locations"), from the
// SFG Data API table oracle_894e5742 (STOCK_REPORT), read server-side on the LAN and paged past the 1000-row default.
// Location by godown: "KGP" / "KHARAGPUR" in the plant or godown name = Kharagpur; every other godown (S1–S10 sheds) =
// Poly Park. Read only on ERP. Items are added to the item master as they are found.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { apiTable } from "../cards/clone.ts";
import { flangeKey, kindOf, parseFlange } from "./flange.ts";
import type { DpPlant } from "./settings.ts";

export const STOCK_REPORT = "oracle_894e5742";
/** Drum material: wooden flanges, battens / leggings, gutka, tie rods and bush plates (ERP group SP07 / SP05). */
const DRUM_ITEM = /WOODEN FLANGE|LEGG?ING|BATTEN|LAGING|GUTKA|GUTKHA|^TS \(|TIE ROD|BUSH PLATE|^PLATE \(/i;

export const plantOfGodown = (plantName: string, godown: string): DpPlant => (/\bKGP\b|KHARAGPUR/i.test(`${plantName} ${godown}`) ? "kgp" : "dhulagori");

export type StockLine = { code: string; name: string; unit: string; plant: DpPlant; qty: number };

/** STOCK_REPORT rows → drum material stock per item and plant (batches and godowns added up). */
export function drumStock(rows: Record<string, unknown>[]): StockLine[] {
  const out = new Map<string, StockLine>();
  for (const r of rows) {
    const name = String(r.ITEM_NAME ?? "").trim();
    const code = String(r.ITEM_CODE ?? "").trim();
    if (!code || !DRUM_ITEM.test(name) || /STEEL DRUM/i.test(name)) continue;
    const plant = plantOfGodown(String(r.PLANT_NAME ?? ""), String(r.GODOWN_NAME ?? ""));
    const k = `${plant}|${code}`;
    const qty = Number(r.YRCLQTY_ENGINE ?? 0) || 0;
    const was = out.get(k);
    if (was) was.qty += qty;
    else out.set(k, { code, name, unit: String(r.UM ?? "NO").trim() || "NO", plant, qty });
  }
  return [...out.values()];
}

/** Item master fields of an item name. */
export function itemFields(name: string) {
  const f = parseFlange(name);
  return { kind: kindOf(name), dia: f?.dia ?? null, thick: f?.thick ?? null, c: f?.c ?? null, seg: f?.seg ?? 0, flangeKey: f ? flangeKey(f) : null };
}

/** Reads STOCK_REPORT and replaces the ERP stock snapshot. */
export async function syncDrumStock(db: Pick<PrismaClient, "dpItem" | "dpStock" | "$transaction">, base: string, now = new Date()) {
  const lines = drumStock(await apiTable(base, STOCK_REPORT));
  const items = new Map(lines.map((l) => [l.code, l]));
  await db.$transaction(
    async (tx) => {
      for (const l of items.values()) {
        const data = { name: l.name, unit: l.unit, ...itemFields(l.name) };
        await tx.dpItem.upsert({ where: { code: l.code }, create: { code: l.code, ...data }, update: data });
      }
      await tx.dpStock.deleteMany({ where: { source: "erp" } });
      await tx.dpStock.createMany({ data: lines.map((l) => ({ plant: l.plant, itemCode: l.code, qty: l.qty, source: "erp", asOf: now })) });
    },
    { timeout: 120_000, maxWait: 20_000 },
  );
  return { items: items.size, lines: lines.length, flanges: [...items.values()].filter((l) => itemFields(l.name).kind === "flange").length };
}
