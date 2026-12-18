// The price-move page's reads (laser-tender app/quotations/price-move/page.tsx:31-47), cached until the next write (lib/cached.ts).
// The live aluminium price is read from the Google sheet once per cache period, not on every table page turn.
import { life } from "@/lib/cached";
import { db } from "@/lib/db";
import { DEFAULT_SOURCE, readAlPrice, readRules, readSettings, selectQuotes, type Mail, type Quote } from "./price-move.ts";

export interface Draft { id: number; quote_id: number; at: string; kind: string; move_pct: number; al_now: number; quotation_no: string; party_name: string; mails: Mail[] }

/** Quotations, open drafts, rules, price source and today's aluminium price (or why there is none). `today` = IST day. */
export async function priceMoveView(today: string) {
  "use cache: remote";
  life();
  const [settings, rules, quotes, drafts] = await Promise.all([
    readSettings(db).catch(() => DEFAULT_SOURCE),
    readRules(db),
    db.$queryRawUnsafe<Quote[]>(selectQuotes()),
    db.$queryRawUnsafe<Draft[]>(`SELECT e.id, e.quote_id, e.at::text AS at, e.kind, e.move_pct::float8 AS move_pct, e.al_now::float8 AS al_now, e.mails, q.quotation_no, q.party_name
      FROM price_quote_event e JOIN price_quote q ON q.id = e.quote_id WHERE e.status = 'DRAFT' ORDER BY e.id`),
  ]);
  let al: number | null = null, alDate = "", alError = "";
  try {
    const p = await readAlPrice(db, today);
    al = p.price;
    alDate = p.date;
  } catch (err) {
    alError = err instanceof Error ? err.message : String(err);
  }
  return { settings, rules, quotes, drafts, al, alDate, alError };
}
