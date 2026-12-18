// PV base date for variable offers (Puja, 15-Dec-26).
// A VARIABLE item line needs its base date. When the mail reading gave none, the mail and its attachment text are checked twice:
//   check 1: a text scan for base-date wording with a date next to it;
//   check 2: a second, independent AI read that is asked only about the base date (the stronger model, over the longer text).
// Only when BOTH checks find nothing is the client asked by email for the base date. When either check finds a date, the lines get it
// (with where it was found); when the checks disagree, or a rule is written instead of a date, or check 2 cannot run, nothing is sent
// and the case is HELD for the account holder. Every check and mail is logged in pv_base_date_query; a docket is mailed once.
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { Db } from './sql.ts';
import type { FeedThread } from './mail-match.ts';
import type { MessagesClient } from './mail-extract.ts';
import { sendMail, type Mail } from './price-move.ts';

export interface CheckResult { ran: boolean; date: string | null; quote: string | null; mentions: string[]; note?: string }

const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, '0');
const valid = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= 31 && !Number.isNaN(Date.parse(`${y}-${pad(m)}-${pad(d)}`));

/** First date in a short piece of text: 01.10.2026, 1/10/26, 1-Oct-2026, 1st October 2026, October 2026 (= 1st of the month), 2026-10-01. Indian order (day first). */
export function firstDate(t: string): string | null {
  const year = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  const cands: { at: number; iso: string }[] = [];
  for (const m of t.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) if (valid(+m[1], +m[2], +m[3])) cands.push({ at: m.index!, iso: `${m[1]}-${m[2]}-${m[3]}` });
  for (const m of t.matchAll(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})\b/g)) { const y = year(m[3]); if (valid(y, +m[2], +m[1])) cands.push({ at: m.index!, iso: `${y}-${pad(+m[2])}-${pad(+m[1])}` }); }
  for (const m of t.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?[\s.-]*([A-Za-z]{3,9})[\s.,'-]*(\d{2}|\d{4})\b/g)) {
    const mo = MON[m[2].toLowerCase().slice(0, m[2].toLowerCase().startsWith('sept') ? 4 : 3)]; const y = year(m[3]);
    if (mo && valid(y, mo, +m[1])) cands.push({ at: m.index!, iso: `${y}-${pad(mo)}-${pad(+m[1])}` });
  }
  for (const m of t.matchAll(/\b([A-Za-z]{3,9})[\s.,'-]+(\d{4})\b/g)) {
    const mo = MON[m[1].toLowerCase().slice(0, 3)]; if (mo && m[1].length >= 3 && valid(+m[2], mo, 1)) cands.push({ at: m.index!, iso: `${m[2]}-${pad(mo)}-01` });
  }
  cands.sort((a, b) => a.at - b.at);
  return cands[0]?.iso ?? null;
}

const BASE_WORDS = /\b(base\s*(date|month|price\s*date|index|indices)|price\s*base\s*date|base\s*(?:rates?|prices?)\s*(?:as\s*on|of)|ieema\s*(?:index|indices)?\s*(?:as\s*on|of\s*(?:the\s*)?month))/gi;

/** Check 1: every place the mail or its attachment text talks about a base date; a date within 80 characters after the words counts as found. */
export function scanBaseDate(text: string): CheckResult {
  const mentions: string[] = []; let date: string | null = null, quote: string | null = null;
  for (const m of text.matchAll(BASE_WORDS)) {
    const piece = text.slice(m.index!, m.index! + m[0].length + 80).replace(/\s+/g, ' ').trim();
    mentions.push(piece);
    const d = firstDate(piece.slice(m[0].length));
    if (d && !date) { date = d; quote = piece; }
  }
  return { ran: true, date, quote, mentions: mentions.slice(0, 10) };
}

const BaseDateAnswer = z.object({
  mentioned: z.boolean(),                         // the text talks about a PV base date / base month at all
  base_date: z.string().nullable(),               // YYYY-MM-DD, only if a date (or month) is actually written
  quote: z.string().nullable(),                   // the exact words that state it
  rule: z.string().nullable(),                    // a rule written instead of a date (e.g. "one month prior to bid opening")
});

const ASK = `You check one enquiry email thread and its attachment text for ONE thing: the price variation (PV) base date. It may be called base date, base month, base price date, base index date, or "IEEMA/CACMAI index as on <date>". Read all of the text, including tables and annexures.
- mentioned: true if the text talks about a PV base date or base month at all.
- base_date: the date written, as YYYY-MM-DD (a month alone = the 1st of that month). null if no actual date or month is written. Never infer one.
- quote: the exact words, copied character for character, that state it (under 200 characters).
- rule: if a rule is written instead of a date (for example "IEEMA of the month one month prior to the date of bid opening"), copy it here; else null.`;

/** Check 2: an independent read with the stronger model over the longer text, asked only about the base date. A quote not found in the text is ignored. */
export async function aiBaseDateCheck(client: MessagesClient | undefined, t: Pick<FeedThread, 'subject' | 'body' | 'ocr_text'>, model = process.env.MAIL_AI_ESCALATE_MODEL && process.env.MAIL_AI_ESCALATE_MODEL !== 'none' ? process.env.MAIL_AI_ESCALATE_MODEL : 'claude-sonnet-5-5'): Promise<CheckResult> {
  if (!client) return { ran: false, date: null, quote: null, mentions: [], note: 'second check not run: no AI key' };
  const text = `Subject: ${t.subject}\n\n=== EMAIL TEXT ===\n${(t.body ?? '').slice(0, 30000)}\n\n=== TEXT EXTRACTED FROM ATTACHMENTS ===\n${(t.ocr_text ?? '').slice(0, 60000) || '(none)'}`;
  const res = await client.messages.parse({ model, max_tokens: 1500, system: ASK, messages: [{ role: 'user', content: text }], output_config: { format: zodOutputFormat(BaseDateAnswer), effort: 'medium' } });
  const a = res.stop_reason === 'end_turn' ? res.parsed_output : null;
  if (!a) return { ran: false, date: null, quote: null, mentions: [], note: `second check stopped: ${res.stop_reason}` };
  const sq = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const proved = !!a.quote && sq(text).includes(sq(a.quote));
  const date = proved && a.base_date && /^\d{4}-\d{2}-\d{2}$/.test(a.base_date) && !Number.isNaN(Date.parse(a.base_date)) ? a.base_date : null;
  const mentions = [a.mentioned ? (a.quote ?? 'mentioned (no quote)') : '', a.rule ? `rule: ${a.rule}` : ''].filter(Boolean);
  return { ran: true, date, quote: proved ? a.quote : null, mentions, note: a.base_date && !date ? 'a date was given but its words are not in the mail: ignored' : undefined };
}

export type BaseDateDecision =
  | { kind: 'FOUND'; date: string; source: string }
  | { kind: 'ASK' }
  | { kind: 'HOLD'; reason: string };

/** Both checks together. A client mail only when both ran and neither found any mention or date. */
export function decideBaseDate(c1: CheckResult, c2: CheckResult): BaseDateDecision {
  if (c1.date && c2.date && c1.date !== c2.date) return { kind: 'HOLD', reason: `the two checks found different base dates (${c1.date} / ${c2.date}): confirm which one applies` };
  if (c2.date) return { kind: 'FOUND', date: c2.date, source: `mail (check 2): "${c2.quote}"${c1.date ? ' (check 1 agrees)' : ''}` };
  if (c1.date) return { kind: 'FOUND', date: c1.date, source: `mail (check 1): "${c1.quote}"` };
  if (!c2.ran) return { kind: 'HOLD', reason: `${c2.note ?? 'second check did not run'}: the client is not mailed until the mail has been checked twice` };
  if (c1.mentions.length || c2.mentions.length) return { kind: 'HOLD', reason: `the mail talks about the base date but gives no date (${[...c2.mentions, ...c1.mentions].slice(0, 2).join(' / ')}): check the tender documents before asking the client` };
  return { kind: 'ASK' };
}

export interface BaseDateMailInput { to: string; cc: string; docketNo: string; partyRef: string | null; subject: string; contact: string | null; items: string[] }
export function baseDateMail(i: BaseDateMailInput): Mail {
  const ref = i.partyRef ? `your enquiry ref. ${i.partyRef}` : `your enquiry "${i.subject}"`;
  const lines = i.items.slice(0, 15).map((n, k) => `${k + 1}. ${n}`).join('\n');
  return {
    to: i.to, cc: i.cc, ref: `pv-base-date-${i.docketNo}`,
    subject: `Base date for price variation - ${i.partyRef ?? i.subject}`,
    body: `Dear ${i.contact || 'Sir/Madam'},\n\nThank you for ${ref}.\n\nWe understand the prices are to be quoted on a price variation basis. To prepare our offer, please confirm the base date (base month of the IEEMA / CACMAI indices) applicable for the following items:\n\n${lines}\n\nIf the price variation formula, the event that fixes the applicable index (offer, dispatch or delivery) and any ceiling are stated in the tender, please share that clause as well.\n\nRegards,\nLaser Power & Infra Limited`,
  };
}

async function setting(db: Db, key: string): Promise<string> {
  try { return String((await db.query('SELECT value FROM app_setting WHERE key = $1', [key])).rows[0]?.value ?? '').trim(); }
  catch (e) { if ((e as { code?: string })?.code === '42P01') return ''; throw e; }
}

export interface EnsureDeps { client?: MessagesClient; send?: (m: Mail) => Promise<string> }
export interface EnsureResult { status: 'NOT_NEEDED' | 'FOUND' | 'SENT' | 'HELD' | 'ERROR' | 'ALREADY_ASKED'; note: string }

/** For one docket: VARIABLE lines without a base date -> two checks -> fill, hold, or mail the client. Safe to repeat. */
export async function ensureBaseDates(db: Db, docketNo: string, t: FeedThread | null, deps: EnsureDeps = {}): Promise<EnsureResult> {
  const lines = (await db.query(`SELECT id::text, coalesce(nullif(btrim(party_item_name), ''), propose_erp_item) AS name FROM enquiry_item
      WHERE docket_no = $1 AND deleted_at IS NULL AND offer_basis = 'VARIABLE' AND base_date IS NULL ORDER BY id`, [docketNo])).rows as { id: string; name: string }[];
  if (!lines.length) return { status: 'NOT_NEEDED', note: 'no variable line without a base date' };
  const asked = (await db.query(`SELECT 1 FROM pv_base_date_query WHERE docket_no = $1 AND status = 'SENT' LIMIT 1`, [docketNo])).rows[0];
  if (asked) return { status: 'ALREADY_ASKED', note: 'client already asked for the base date' };
  const e = (await db.query(`SELECT enquiry_from_email, email_subject, enquiry_tender_no, enquiry_contact_person FROM enquiry WHERE docket_no = $1`, [docketNo])).rows[0] ?? {};
  const thread = t ?? { subject: e.email_subject ?? '', body: '', ocr_text: '', thread_id: null } as unknown as FeedThread;
  const c1 = scanBaseDate(`${thread.subject}\n${thread.body ?? ''}\n${thread.ocr_text ?? ''}`);
  let c2: CheckResult;
  try { c2 = await aiBaseDateCheck(deps.client, thread); } catch (err) { c2 = { ran: false, date: null, quote: null, mentions: [], note: `second check failed: ${(err as Error).message}` }; }
  const d = decideBaseDate(c1, c2);
  const log = (status: string, note: string, mail?: Mail, messageId?: string | null) => db.query(
    `INSERT INTO pv_base_date_query (docket_no, thread_id, to_email, cc, subject, body, check1, check2, status, note, message_id, sent_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11, CASE WHEN $9 = 'SENT' THEN now() END)`,
    [docketNo, thread.thread_id ?? null, mail?.to ?? null, mail?.cc ?? null, mail?.subject ?? null, mail?.body ?? null, JSON.stringify(c1), JSON.stringify(c2), status, note, messageId ?? null]);

  if (d.kind === 'FOUND') {
    await db.query(`UPDATE enquiry_item SET base_date = $2::date, base_date_source = $3, updated_at = now(), updated_by = 'pv-base-date'
      WHERE id::text = ANY($1) AND base_date IS NULL`, [lines.map(l => l.id), d.date, d.source.slice(0, 500)]);
    await log('FOUND', d.source);
    return { status: 'FOUND', note: `base date ${d.date} from the ${d.source}` };
  }
  if (d.kind === 'HOLD') { await log('HELD', d.reason); return { status: 'HELD', note: d.reason }; }

  const to = String(e.enquiry_from_email ?? '').trim();
  if (!to) { const n = 'no client email address on the enquiry'; await log('HELD', n); return { status: 'HELD', note: n }; }
  const cc = (await setting(db, 'pv_base_date_cc')) || (await setting(db, 'price_move_cc'));
  const mail = baseDateMail({ to, cc, docketNo, partyRef: e.enquiry_tender_no ?? null, subject: e.email_subject ?? docketNo, contact: e.enquiry_contact_person ?? null, items: lines.map(l => l.name) });
  try {
    const id = await (deps.send ?? sendMail)(mail);
    await log('SENT', 'both checks found no base date: client asked', mail, id);
    return { status: 'SENT', note: `base date asked from ${to}` };
  } catch (err) {
    const n = `mail not sent: ${(err as Error).message}`; await log('ERROR', n, mail); return { status: 'ERROR', note: n };
  }
}
