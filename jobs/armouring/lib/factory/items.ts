// Phase 2: the ERP item master (PPT_ITEM_MAST through the SFG Data API), and matching what a document says to an item.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { ITEM_TABLE, readTable } from "../dhulagori/source.ts";

export type Item = { code: string; name: string; unit: string | null };

/** Capital goods, services and scrap are never received as material. */
const SKIP_GROUPS = new Set(["CAPITALS", "SERVICES", "SCRAP & WASTAGE"]);

export async function syncItems(db: PrismaClient, read: (t: string) => Promise<Record<string, string | null>[]> = readTable) {
  const rows = await read(ITEM_TABLE);
  const items = [
    ...new Map(
      rows
        .filter((r) => r.IC?.trim() && r.NAME?.trim() && !SKIP_GROUPS.has(r.L2 ?? ""))
        .map((r) => [r.IC!.trim(), { code: r.IC!.trim(), name: r.NAME!.trim(), unit: r.UM?.trim() || null, grp: r.L3?.trim() || null }]),
    ).values(),
  ];
  if (!items.length) throw new Error("The item master came back empty; kept the last copy");
  await db.$transaction(
    async (tx) => {
      await tx.factoryItem.deleteMany();
      await tx.factoryItem.createMany({ data: items });
    },
    { timeout: 60_000 },
  );
  return items.length;
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9.]+/g, " ").trim();
/** The words worth searching on: 2+ characters, not unit or filler words. */
const FILLER = new Set(["KG", "KGS", "NOS", "NO", "MTR", "MTRS", "M", "QTY", "THE", "OF", "AND", "FOR", "WITH", "MM", "SQ"]);
export const words = (s: string) => [...new Set(norm(s).split(" ").filter((w) => w.length >= 2 && !FILLER.has(w)))];

/** An item code printed on the document, as the ERP writes them: two letters, seven digits (e.g. MX0100009). */
export const codeIn = (s: string) => /\b([A-Z]{2}\d{7})\b/.exec(s.toUpperCase())?.[1] ?? null;

/**
 * The item a document line is, or null when not sure. A printed code that is in the master wins; else an item whose
 * name is the same text, or the only candidate that has every word. Never the best of several: a person picks then.
 */
export function pickItem(text: string, printedCode: string | null, candidates: Item[]): { code: string; by: "code" | "name" } | null {
  const code = (printedCode && codeIn(printedCode)) || codeIn(text);
  if (code && candidates.some((c) => c.code === code)) return { code, by: "code" };
  const w = words(text);
  if (!w.length) return null;
  const same = candidates.filter((c) => norm(c.name) === norm(text));
  if (same.length === 1) return { code: same[0].code, by: "name" };
  const all = candidates.filter((c) => {
    const n = ` ${norm(c.name)} `;
    return w.every((x) => n.includes(` ${x} `));
  });
  return all.length === 1 ? { code: all[0].code, by: "name" } : null;
}

/** Items whose code or name holds every word typed, for the picker and for matching. */
export async function findItems(db: PrismaClient, text: string, take = 12): Promise<Item[]> {
  const code = codeIn(text);
  const w = words(text).slice(0, 6);
  if (!w.length && !code) return [];
  return db.factoryItem.findMany({
    where: code ? { OR: [{ code }, { AND: w.map((x) => ({ name: { contains: x, mode: "insensitive" as const } })) }] } : { AND: w.map((x) => ({ name: { contains: x, mode: "insensitive" as const } })) },
    select: { code: true, name: true, unit: true },
    orderBy: { name: "asc" },
    take,
  });
}

/** Match one line against the master: the candidates are what the search finds for its words and printed code. */
export async function matchItem(db: PrismaClient, text: string, printedCode: string | null) {
  const found = await findItems(db, `${printedCode ?? ""} ${text}`.trim(), 50);
  return pickItem(text, printedCode, found);
}
