// Phase 1b: trace an order-copy mail back to production orders. Pure: the sync passes the orders in.
import { z } from "zod";
import { matchKey } from "../factory/stages.ts";

/** What an order copy says, as the reader (lib/mail/extract.ts) returns it: null where the copy does not say.
 * Every field is required (structured output); "not given" is null, never a guess. */
export const OrderCopy = z.object({
  isOrderCopy: z.boolean(),
  poNo: z.string().nullable(),
  contractNo: z.string().nullable(),
  poDate: z.string().nullable(),
  party: z.string().nullable(),
  items: z
    .array(
      z.object({
        description: z.string().nullable(),
        sizeSqmm: z.number().nullable(),
        cores: z.number().nullable(),
        qtyKm: z.number().nullable(),
      }),
    ),
  note: z.string().nullable(),
});
export type OrderCopy = z.infer<typeof OrderCopy>;

export type OrderForMatch = { prodOrder: string; party: string | null; cable: string | null; sizeSqmm: number | null; cores: number | null; contractNos: string[]; poNos?: string[] };
export type Match = { prodOrder: string; matchedOn: "contract" | "party_size"; key: string };

/** Words that say nothing about which company it is. */
const FILLER = new Set(["MS", "M", "S", "THE", "AND", "OF", "LTD", "LIMITED", "PVT", "PRIVATE", "CO", "COMPANY", "CORP", "CORPORATION", "INC", "LLP", "INDIA", "ENTERPRISES", "ENTERPRISE"]);
const words = (s: string) => s.toUpperCase().replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length >= 2 && !FILLER.has(w));

/** Same company: every telling word of the shorter name is in the longer one ("M/s ABC Power Ltd" = "ABC POWER LIMITED"). */
export function sameParty(a: string, b: string): boolean {
  const [x, y] = [words(a), words(b)].sort((p, q) => p.length - q.length);
  return x.length > 0 && x.every((w) => y.includes(w));
}

const sameNum = (a: number | null | undefined, b: number | null | undefined) => a != null && b != null && Math.abs(a - b) < 0.01;

/** The ERP's party ref. "620003061 (WBSEDCL - RDSS - PKG-12)" → "620003061": the PO no. without the note after it. */
export const poNumber = (ref: string) => ref.replace(/\s*\(.*$/, "").trim() || ref;

/**
 * The orders an order copy belongs to. A contract or PO number that is an order's contract no. in SFG, or the party PO
 * no. of its contract in the ERP (phase 1c), is a firm match,
 * and when there is one, nothing weaker is added. Without one: same party, and an item of the same size (and cores,
 * when both say) = a weaker match, named as such on screen.
 */
export function matchOrders(copy: OrderCopy, orders: OrderForMatch[]): Match[] {
  const numbers = [copy.contractNo, copy.poNo].filter((n): n is string => !!n && matchKey(n).length >= 4);
  const firm = orders.flatMap((o): Match[] => {
    const keys = [...o.contractNos, ...(o.poNos ?? []).map(poNumber)].map(matchKey);
    const hit = numbers.find((n) => keys.includes(matchKey(n)));
    return hit ? [{ prodOrder: o.prodOrder, matchedOn: "contract", key: hit }] : [];
  });
  if (firm.length || !copy.party) return firm;
  return orders.flatMap((o): Match[] => {
    if (!o.party || !sameParty(copy.party!, o.party)) return [];
    const item = copy.items.find((i) => sameNum(i.sizeSqmm, o.sizeSqmm) && (i.cores == null || o.cores == null || sameNum(i.cores, o.cores)));
    return item ? [{ prodOrder: o.prodOrder, matchedOn: "party_size", key: `${copy.party} · ${item.cores ?? "?"}C x ${item.sizeSqmm} sq mm` }] : [];
  });
}
