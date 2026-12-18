// master_contact: the WhatsApp contacts of the party contact sheet, one row per number, with the company each relates to.
// Filled by `npm run import:contacts` (scripts/master-contact-import.ts); the sheet is only read.
import { toWhatsAppNumber } from "../tender/allocation-reminder.ts";
import type { Db } from "../tender/sql.ts";

export const CONTACT_SHEET = "1u_dWib42KT9XFBUpS4_J765pUjV1XgnaZXBQeILgwAQ";
export const CONTACT_TABS = [
  { tab: "LASER", relation: "LASER" },
  { tab: "GMD - Water", relation: "GMD" },
  { tab: "OTHER PARTIES", relation: "OTHER" },
] as const;

const COLUMNS = { party: "Party / Company", contact: "Contact (as saved in WhatsApp)", number: "WhatsApp No.", match: "Quotation Match" };
const MATCH = ["", "Confirmed", "Likely", "Verify"];

export type Contact = { whatsapp_no: string; party_company: string | null; contact_name: string; relation: (typeof CONTACT_TABS)[number]["relation"]; match_status: string | null };
export type Skipped = { tab: string; row: number; reason: string };

/** The tabs' values (header row first, in CONTACT_TABS order) as rows. Throws when a tab is empty or lost a column: then nothing is imported. Pure. */
export function parseContacts(tabs: unknown[][][]): { rows: Contact[]; skipped: Skipped[] } {
  const rows: Contact[] = [];
  const skipped: Skipped[] = [];
  const seen = new Map<string, string>();
  CONTACT_TABS.forEach(({ tab, relation }, t) => {
    const [head = [], ...body] = tabs[t] ?? [];
    const headers = head.map((h) => String(h ?? "").trim());
    const missing = Object.values(COLUMNS).filter((c) => !headers.includes(c));
    if (missing.length) throw new Error(`Tab "${tab}": missing column ${missing.join(", ")}`);
    if (!body.length) throw new Error(`Tab "${tab}": no rows`);
    body.forEach((r, i) => {
      const cell = (c: keyof typeof COLUMNS) => String(r[headers.indexOf(COLUMNS[c])] ?? "").trim();
      if (r.every((v) => String(v ?? "").trim() === "")) return;
      const contact = cell("contact");
      const match = cell("match");
      // The sheet writes every number as +<country code>…; without the + the country is not known, so it is not guessed.
      const number = cell("number").startsWith("+") ? toWhatsAppNumber(cell("number")) : null;
      const reason = !number
        ? "no usable number with country code"
        : !contact
          ? "no contact name"
          : !MATCH.includes(match)
            ? `unknown match status "${match}"`
            : seen.has(number)
              ? `number already in ${seen.get(number)}`
              : null;
      if (reason || !number) return void skipped.push({ tab, row: i + 2, reason: reason! });
      seen.set(number, `${tab} row ${i + 2}`);
      rows.push({ whatsapp_no: number, party_company: cell("party") || null, contact_name: contact, relation, match_status: match || null });
    });
  });
  return { rows, skipped };
}

const FROM_SHEET = "jsonb_to_recordset($1::jsonb) AS x(whatsapp_no text, party_company text, contact_name text, relation text, match_status text)";
const DIFFERS = "(c.party_company, c.contact_name, c.relation, c.match_status) IS DISTINCT FROM (x.party_company, x.contact_name, x.relation, x.match_status)";

/** What saving these rows would do. notInSheet: numbers saved earlier that the sheet no longer has; they are kept. */
export async function compareContacts(db: Db, rows: Contact[]): Promise<{ added: number; changed: number; unchanged: number; notInSheet: number }> {
  const res = await db.query(
    `SELECT (count(*) FILTER (WHERE c.whatsapp_no IS NULL))::int AS "added",
            (count(*) FILTER (WHERE c.whatsapp_no IS NOT NULL AND x.whatsapp_no IS NOT NULL AND ${DIFFERS}))::int AS "changed",
            (count(*) FILTER (WHERE c.whatsapp_no IS NOT NULL AND x.whatsapp_no IS NOT NULL AND NOT ${DIFFERS}))::int AS "unchanged",
            (count(*) FILTER (WHERE x.whatsapp_no IS NULL))::int AS "notInSheet"
     FROM master_contact c FULL JOIN ${FROM_SHEET} ON x.whatsapp_no = c.whatsapp_no`,
    [JSON.stringify(rows)],
  );
  return res.rows[0];
}

/** Adds new numbers and updates known ones, in one statement: all or nothing. Never deletes. */
export async function saveContacts(db: Db, rows: Contact[]): Promise<void> {
  await db.query(
    `INSERT INTO master_contact AS c (whatsapp_no, party_company, contact_name, relation, match_status)
     SELECT whatsapp_no, party_company, contact_name, relation, match_status FROM ${FROM_SHEET}
     ON CONFLICT (whatsapp_no) DO UPDATE SET party_company = excluded.party_company, contact_name = excluded.contact_name,
       relation = excluded.relation, match_status = excluded.match_status`,
    [JSON.stringify(rows)],
  );
}
