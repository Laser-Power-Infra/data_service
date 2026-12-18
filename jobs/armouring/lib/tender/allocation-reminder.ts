// The Status reminder's reading and wording (laser-tender lib/allocationReminder.ts): per allocated person, the dockets whose Status
// is still empty, one week (by enquiry date) per run. laser-tender sent it hourly on WhatsApp through the notification queue on the
// office LAN (its lib/tenderQueue.ts, app/api/scheduler/allocation-reminder). That weekly list is not sent from here: nothing counts
// runs or is scheduled (sendAllocationReminders and nextRun are not ported).
// Below it, the follow-up that replaces it here (user, 15-Dec-26): one enquiry per person at a time, Purchase first, answered by a
// WhatsApp reply; sent through the same queue (lib/tender/notify.ts) by /api/jobs/enquiry-followup (asks and replies: ./followup.ts).
import { createHmac, timingSafeEqual } from "node:crypto";
import { classifyTenderPurchase } from "./allocation.ts";
import type { Db } from "./sql.ts";

export interface PendingDocket { docket: string; week: string | null; weekLabel: string | null }

// laser-tender lib/allocationReminder.ts:11-25. Status and Allocated To are app-owned (SmartsheetTender); the enquiry date comes from `enquiry`, as on the list.
// `missing`: the follow-up's fields still empty: Status, Reverse Auction, Lost / Still Scope (not asked once a contract exists: the form shows
// Awarded). Contact No, Email Id and Email Subject Line are not theirs to fill (user, 15-Dec-26).
const empty = (col: string, label: string) => `CASE WHEN NULLIF(btrim(t.${col}), '') IS NULL THEN '${label}' END`;
const PENDING_SQL = `
  WITH p AS (
    SELECT t."docketNumber" AS docket, t."allocatedTo" AS allocated, NULLIF(btrim(t."partyName"), '') AS party,
           COALESCE(NULLIF(btrim(e.enquiry_category), ''), NULLIF(btrim(t."tenderPurchase"), '')) AS category,
           NULLIF(btrim(t.status), '') IS NULL AS no_status, NULLIF(btrim(t.status), '') AS status,
           NULLIF(btrim(t."quotationNumber"), '') AS quotation,
           array_to_string(ARRAY[${empty("status", "Status")}, ${empty('"reverseAuctionApplicable"', "Reverse Auction")},
             CASE WHEN NULLIF(btrim(t."contractNo"), '') IS NULL THEN ${empty('"LostStillScope"', "Lost / Still Scope")} END], ', ') AS missing,
           COALESCE(e.enquiry_date, CASE WHEN t."enquiryDate" ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN t."enquiryDate"::date END) AS d
      FROM "SmartsheetTender" t
      LEFT JOIN enquiry e ON btrim(e.docket_no) = t."docketNumber"
     WHERE NULLIF(btrim(t."allocatedTo"), '') IS NOT NULL
       AND t."docketNumber" IS NOT NULL
       AND e.deleted_at IS NULL)
  SELECT docket, allocated, party, category, missing, to_char(d, 'YYYY-MM-DD') AS date, to_char(d, 'DD Mon YYYY') AS "dateLabel",
         to_char(date_trunc('week', d), 'YYYY-MM-DD') AS week,
         to_char(date_trunc('week', d), 'DD Mon YYYY') AS "weekLabel", status, no_status, quotation
    FROM p WHERE no_status OR docket = ANY($1::text[])`; // $1: dockets asked again although their Status is filled (a "no response" reply)

/** laser-tender lib/allocationReminder.ts:28. Pending dockets per person (upper-cased name). "A, B" in Allocated To counts for both. */
export async function readPendingByPerson(db: Db): Promise<Map<string, PendingDocket[]>> {
  const { rows } = await db.query(PENDING_SQL, [[]]);
  const byPerson = new Map<string, PendingDocket[]>();
  for (const r of rows as Array<PendingDocket & { allocated: string }>) {
    for (const name of r.allocated.split(",").map((n) => n.trim().toUpperCase()).filter(Boolean)) {
      if (!byPerson.has(name)) byPerson.set(name, []);
      byPerson.get(name)!.push({ docket: r.docket, week: r.week, weekLabel: r.weekLabel });
    }
  }
  return byPerson;
}

const plural = (n: number) => `${n} docket${n === 1 ? "" : "s"}`;

/**
 * laser-tender lib/allocationReminder.ts:46. The text for one week of the person's pending dockets: run 0 = newest week, then older,
 * dockets without a date last, then round again.
 */
export function buildReminderText(name: string, dockets: PendingDocket[], run: number): string {
  const weeks = new Map<string, PendingDocket[]>();
  for (const d of dockets) {
    const key = d.week ?? "";
    if (!weeks.has(key)) weeks.set(key, []);
    weeks.get(key)!.push(d);
  }
  const keys = [...weeks.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : b.localeCompare(a)));
  const i = run % keys.length;
  const week = weeks.get(keys[i])!;
  const list = week.map((d) => d.docket).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const title = keys[i] ? `Week of ${week[0].weekLabel}` : "No enquiry date";
  return `*Status pending: ${title} (${plural(list.length)})*\n` +
    `Hi ${name}, please update the Status on the dashboard for:\n\n${list.join("\n")}\n\n` +
    `Week ${i + 1} of ${keys.length}, ${plural(dockets.length)} pending in all.`;
}

/** laser-tender lib/allocationReminder.ts:76. Digits with country code; null when unusable. */
export function toWhatsAppNumber(phone: string | null): string | null {
  const digits = phone?.replace(/\D/g, "") ?? "";
  return /^\d{8,15}$/.test(digits) ? digits : null;
}

// ── Follow-up, one enquiry at a time (user, 15-Dec-26) ──────────────────────────────────────────────────────────────────

/** The fields the follow-up form offers and asks for. */
export const FOLLOWUP_FIELDS = ["status", "reverseAuction", "lostStillScope"] as const;

/** pending: all of the person's dockets whose Status is empty, as Enquiries shows them with Assigned to = the person and Status = blank (user, 16-Dec-26).
 *  lastStatus: the Status saved from a "no response" reply, when the docket is asked again the next day. */
export interface Followup { name: string; docket: string; category: string | null; party: string | null; dateLabel: string | null; missing: string; pending: number; lastStatus?: string | null }

/**
 * Per allocated person, the one enquiry to ask about now: of those whose Status is empty (user, 15-Dec-26: only those are due),
 * Purchase first, then the latest enquiry date (no date last; user, 15-Dec-26), then the higher docket. `missing` names what the message asks for.
 * `keep` (person -> docket): the docket already asked of that person, picked again while still pending (one at a time, user, 15-Dec-26).
 */
export async function readFollowups(db: Db, keep = new Map<string, string>(), skip = new Map<string, Set<string>>()): Promise<Followup[]> {
  type Row = Omit<Followup, "name" | "pending" | "lastStatus"> & { allocated: string; date: string | null; status: string | null; no_status: boolean; quotation: string | null };
  const byPerson = new Map<string, Row[]>();
  const pending = new Map<string, number>();
  for (const r of (await db.query(PENDING_SQL, [[...keep.values()]])).rows as Row[]) {
    if (r.no_status) for (const name of new Set(r.allocated.split(",").map((n) => n.trim().toUpperCase()).filter(Boolean))) pending.set(name, (pending.get(name) ?? 0) + 1);
    if (!r.quotation) continue; // no quotation number yet: not asked (user, 15-Dec-26); noQuotation tells the manager after 2 days
    for (const name of r.allocated.split(",").map((n) => n.trim().toUpperCase()).filter(Boolean)) {
      if (!r.no_status && keep.get(name) !== r.docket) continue; // a filled Status is due only for whom it is asked again
      if (skip.get(name)?.has(r.docket)) continue; // gone twice unanswered and told to the manager: not asked again
      if (!byPerson.has(name)) byPerson.set(name, []);
      byPerson.get(name)!.push(r);
    }
  }
  const purchase = (r: Row) => (classifyTenderPurchase(r.category) === "purchase" ? 0 : 1);
  return [...byPerson].map(([name, rows]) => {
    rows.sort((a, b) => purchase(a) - purchase(b) || (b.date ?? "").localeCompare(a.date ?? "") || b.docket.localeCompare(a.docket, undefined, { numeric: true }));
    const top = rows.find((r) => r.docket === keep.get(name)) ?? rows[0];
    return { name, docket: top.docket, category: top.category, party: top.party, dateLabel: top.dateLabel, missing: top.missing, pending: pending.get(name) ?? 0, ...(top.no_status ? {} : { lastStatus: top.status }) };
  });
}

/** Due dockets still without a quotation number 2 or more days after the enquiry date (user, 15-Dec-26): told to the manager. */
export async function noQuotation(db: Db, today: Date): Promise<Array<{ docket: string; allocated: string; party: string | null; date: string }>> {
  const cutoff = new Date(today.getTime() + 330 * 60_000 - 2 * 86_400_000).toISOString().slice(0, 10); // India date, 2 days back
  return (await db.query(`SELECT docket, allocated, party, date FROM (${PENDING_SQL}) x WHERE no_status AND quotation IS NULL AND date <= $2 ORDER BY date, docket`, [[], cutoff])).rows as never;
}

// Answered by replying on WhatsApp, no form link (user, 15-Dec-26).
export function buildFollowupText(f: Followup): string {
  return `*Follow-up needed: ${f.docket}${f.category ? ` (${f.category})` : ""}*\n` +
    `Hi ${f.name}, ${f.party ? `party: ${f.party}, ` : ""}enquiry date: ${f.dateLabel ?? "not given"}.\n` +
    (f.lastStatus ? `Last update: "${f.lastStatus}". Please reply to this WhatsApp with the latest status of this enquiry ` : `Still to fill: ${f.missing}.\nPlease reply to this WhatsApp with the current status of this enquiry `) +
    `(and Reverse Auction yes / no, Lost / Still Scope, if known).\n\n` +
    (f.pending ? `Your pending follow-ups (enquiries with Status empty): ${f.pending}.` : "You have no other pending follow-up.");
}

// The form link's token: the docket and the person, signed, good for a week. Whoever holds it may edit that one docket.
const mac = (body: string, secret: string) => createHmac("sha256", secret).update(`enquiry-followup:${body}`).digest();
export const FOLLOWUP_LINK_DAYS = 7;

export function signFollowup(docket: string, name: string, secret: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify([docket, name, now + FOLLOWUP_LINK_DAYS * 86_400_000])).toString("base64url");
  return `${body}.${mac(body, secret).toString("base64url")}`;
}

export function verifyFollowup(token: string, secret: string | undefined, now = Date.now()): { docket: string; name: string } | null {
  const [body, sig] = token.split(".");
  if (!secret || !body || !sig) return null;
  const given = Buffer.from(sig, "base64url");
  const want = mac(body, secret);
  if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
  const [docket, name, exp] = JSON.parse(Buffer.from(body, "base64url").toString()) as [string, string, number];
  return exp > now ? { docket, name } : null;
}

/** Envelope of the notification-service (laser-tender lib/tenderQueue.ts:43); extra fields are rejected there. */
export type WhatsAppNotification = { id: string; version: 1; notification_platform: "whatsapp"; type: "whatsapp_text"; recipient: { to: string }; text: string };
export interface FollowupMessage extends Followup { to: string | null; text: string }

/** The messages due now; `to` is null when the person has no usable phone in tender_assignee. `keep` as in readFollowups. */
export async function followupMessages(db: Db, keep?: Map<string, string>, skip?: Map<string, Set<string>>): Promise<FollowupMessage[]> {
  const { rows } = await db.query(`SELECT name, phone FROM tender_assignee`);
  const phones = new Map((rows as Array<{ name: string; phone: string | null }>).map((r) => [r.name.trim().toUpperCase(), toWhatsAppNumber(r.phone)]));
  return (await readFollowups(db, keep, skip)).map((f) => ({ ...f, to: phones.get(f.name) ?? null, text: buildFollowupText(f) }));
}
