import { Prisma } from "../generated/prisma/client.ts";
import type { ColumnDef, RowsTableDef, SqlTableDef } from "./defs.ts";
import type { Row } from "./shared.ts";

// The price-move page's tables (app/quotation/price-move; laser-tender app/quotations/price-move/page.tsx), 12-Dec-26.
// Registered in TABLES (defs.ts). Commercial: signed-in readers only (roles: []). The live columns (Move now, Left for
// negotiation, Trigger now) come from lib/tender/price-move.ts with today's aluminium price, as laser's page.

const text = (key: string, label: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...o });
const num = (key: string, label: string): ColumnDef => ({ key, label, kind: "number", format: "plain" });
const int = (key: string, label: string): ColumnDef => ({ key, label, kind: "number", format: "int" });
const r2 = (n: number | null | undefined) => (n == null ? null : Math.round(n * 100) / 100);
/** Imported inside `rows` so the plain table tests do not load the database or Next's cache. */
const view = async () => {
  const [{ priceMoveView }, { plantToday }] = await Promise.all([import("../tender/price-move-data.ts"), import("../club/load.ts")]);
  const today = plantToday();
  return { today, ...(await priceMoveView(today)) };
};

export const PRICE_MOVE_TABLES = {
  // laser app/quotations/price-move/page.tsx:110-118
  "tq-price-move": {
    name: "tq-price-move",
    title: "Quotations",
    columns: [int("id", "No"), text("quotationNo", "Quotation no.", { copy: true }), text("party", "Party", { copy: true }), text("item", "Item"), num("qty", "Qty"), text("unit", "Unit"),
      text("basis", "Basis"), text("accountHolder", "Account holder"), { key: "firstQuotation", label: "First quotation", kind: "day" }, int("rev", "Rev"),
      num("quotedRate", "Quoted rate"), { key: "validTill", label: "Valid till", kind: "day" }, num("baseAl", "Base Al price"), num("moveNow", "Move now %"),
      num("discountOffered", "Discount offered"), num("leftForNegotiation", "Left for negotiation"), text("triggerNow", "Trigger now")],
    defaultSort: { key: "id", dir: "desc" },
    defaultSize: 25,
    roles: [],
    rows: async () => {
      const { calculation, decide } = await import("../tender/price-move.ts");
      const { today, quotes, rules, drafts, al } = await view();
      return quotes.map((q): Row => {
        const c = calculation(q, al, rules.lifeMonths), d = al == null ? null : decide(q, al, today, rules);
        return {
          id: q.id, quotationNo: q.quotation_no, party: q.party_name, item: q.item, qty: q.quantity, unit: q.unit, basis: q.price_basis, accountHolder: q.account_name,
          firstQuotation: q.first_quote_date, rev: q.rev, quotedRate: q.quoted_rate, validTill: q.validity_date, baseAl: q.base_al,
          moveNow: c.move == null ? null : r2(c.move * 100), discountOffered: c.discountOffered, leftForNegotiation: c.leftForNegotiation,
          triggerNow: q.closed_reason ? `closed: ${q.closed_reason}` : d == null ? "" : d.kind === "NONE" ? d.reason
            : drafts.some((x) => x.quote_id === q.id) ? "draft waiting for approval" : d.kind === "RISE" ? "rise: withdraw and re-quote on the next run" : "fall: discount on the next run",
        };
      });
    },
  } satisfies RowsTableDef,
  // RM mix of one quotation (scope.key = quotation id). laser app/quotations/price-move/page.tsx:143-148
  "tq-price-move-mix": {
    name: "tq-price-move-mix",
    title: "RM mix",
    columns: [text("rm", "RM"), num("kg", "kg per km"), num("then", "Rate then"), num("now", "Rate now"), { key: "nowDate", label: "Rate now as of", kind: "day" }, num("move", "Move %")],
    defaultSort: null, // biggest weight first, as laser
    defaultSize: 25,
    roles: [],
    rows: async ({ key }) => {
      const { itemMix } = await import("../tender/price-move.ts");
      const { today, quotes } = await view();
      const q = quotes.find((x) => String(x.id) === key);
      if (!q) return [];
      const { db } = await import("../db.ts");
      return (await itemMix(db, q.erp_code, q.bom_id, q.quote_date, today)).map((l) => ({
        rm: l.rm_name, kg: l.kg, then: l.then, now: l.now, nowDate: l.now_date ?? null, move: l.then == null || l.now == null ? null : r2(((l.now - l.then) / l.then) * 100),
      }));
    },
  } satisfies RowsTableDef,
  // Triggers on one quotation, newest first (scope.key = quotation id). laser app/quotations/price-move/page.tsx:149-154
  "tq-price-move-events": {
    name: "tq-price-move-events",
    title: "Triggers on this quotation",
    source: ({ key }) => Prisma.sql`(
      SELECT id, to_char(at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS "when", rev, kind, base_al::float8 AS "baseAl", al_now::float8 AS "alNow", move_pct::float8 AS "movePct",
             rate_before::float8 AS "rateBefore", new_rate::float8 AS "newRate", discount_now::float8 AS "discountNow", discount_total::float8 AS "discountTotal",
             CASE WHEN mail_error IS NOT NULL THEN 'NOT ALL SENT: ' || mail_error ELSE lower(status) END AS "mail", coalesce(approved_by, '') AS "approvedBy"
      FROM price_quote_event WHERE quote_id = ${Number(key) || 0}) t`,
    columns: [{ key: "id", label: "id", kind: "number", hidden: true }, text("when", "When"), int("rev", "Rev"), text("kind", "Trigger", { tones: { RISE: "warning", FALL: "good" } }),
      num("baseAl", "Base Al"), num("alNow", "Al then"), num("movePct", "Move %"), num("rateBefore", "Rate before"), num("newRate", "New rate"), num("discountNow", "Discount"),
      num("discountTotal", "Total discount"), text("mail", "Mail"), text("approvedBy", "Approved by")],
    defaultOrder: Prisma.sql`"id" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" DESC`,
    defaultSize: 25,
    roles: [],
  } satisfies SqlTableDef,
};
