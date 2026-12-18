// Next step after a status update (Puja, 15-Dec-26): from the docket's second status update on, an AI suggestion of what
// should be done next, based on the last two statuses (from audit_log, every status save is there) and the docket's facts.
// The suggestion is advice for the account holder: nothing is sent or changed by it.
import { z } from 'zod';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import type { Db } from './sql.ts';
import type { MessagesClient } from './mail-extract.ts';

export const SUGGEST_MODEL = process.env.STATUS_AI_MODEL || 'claude-haiku-5-5';

const Answer = z.object({ next_step: z.string(), why: z.string() });

const SYSTEM = `You help the sales desk of Laser Power & Infra Limited, a cable and conductor maker, decide the next step on one customer enquiry (docket).
You get the docket's facts and its last two status updates, oldest first. Suggest ONE concrete next step for the account holder, in one or two short plain sentences, in English (statuses may be written in Hinglish).
Base it only on what the two statuses and the facts say; if they show no movement between the two updates, say what would move it (for example a follow-up call, a revised offer, asking for the tender result). Do not invent prices, dates or names.
why: one short sentence on what in the two statuses led to the suggestion.`;

export interface StatusChange { status: string | null; at: string; by: string | null }

/** The docket's status changes, newest first (audit_log rows of the list's Status edits and the WhatsApp follow-ups). */
export async function statusHistory(db: Db, docket: string, limit = 20): Promise<StatusChange[]> {
  return (await db.query(
    `SELECT changes->'status'->>'new' AS status, to_char(at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') AS at, actor AS by
       FROM audit_log WHERE table_name = 'SmartsheetTender' AND pk = $1 AND changes ? 'status' ORDER BY at DESC, id DESC LIMIT $2`, [docket, limit])).rows;
}

/** After a status save: with two or more status updates, ask for the next step and keep it. Returns null when not needed. */
export async function suggestNextStep(db: Db, client: MessagesClient, docket: string): Promise<{ suggestion: string; why: string } | null> {
  const last = (await statusHistory(db, docket, 2)).reverse();
  if (last.length < 2) return null;
  const e = (await db.query(
    `SELECT e.party_name, e.utility, e.enquiry_category, to_char(e.enquiry_date, 'YYYY-MM-DD') AS enquiry_date, e.quotation_no,
            to_char(e.quotation_date, 'YYYY-MM-DD') AS quotation_date, e.account_holder, t."LostStillScope" AS lost_still_scope, t."reverseAuctionApplicable" AS reverse_auction,
            (SELECT string_agg(coalesce(nullif(btrim(i.propose_erp_item), ''), i.party_item_name) || coalesce(' x ' || i.qty::text || ' ' || coalesce(i.unit, ''), ''), '; ')
               FROM enquiry_item i WHERE i.docket_no = e.docket_no AND i.deleted_at IS NULL) AS items,
            EXISTS (SELECT 1 FROM costing_run r WHERE r.docket_no = e.docket_no) AS costed
       FROM enquiry e LEFT JOIN "SmartsheetTender" t ON t."docketNumber" = e.docket_no WHERE e.docket_no = $1`, [docket])).rows[0] ?? {};
  const facts = [
    `Docket ${docket}; party ${e.party_name ?? '?'}; utility ${e.utility ?? '?'}; type ${e.enquiry_category ?? '?'}; enquiry date ${e.enquiry_date ?? '?'}`,
    `Costed: ${e.costed ? 'yes' : 'no'}; quotation: ${e.quotation_no ? `${e.quotation_no} on ${e.quotation_date ?? '?'}` : 'not quoted yet'}; lost / still scope: ${e.lost_still_scope ?? '-'}; reverse auction: ${e.reverse_auction ?? '-'}`,
    `Items: ${(e.items ?? '-').slice(0, 1500)}`,
  ].join('\n');
  const updates = last.map((s, i) => `${i + 1}. ${s.at}${s.by ? ` (${s.by})` : ''}: ${s.status ?? '(cleared)'}`).join('\n');
  const res = await client.messages.parse({
    model: SUGGEST_MODEL, max_tokens: 400, system: SYSTEM,
    messages: [{ role: 'user', content: `${facts}\n\nLast two status updates, oldest first:\n${updates}` }],
    ...(SUGGEST_MODEL.startsWith('claude-haiku') ? { thinking: { type: 'disabled' as const } } : {}),
    output_config: { format: zodOutputFormat(Answer) },
  });
  const a = res.stop_reason === 'end_turn' ? res.parsed_output : null;
  if (!a?.next_step?.trim()) return null;
  await db.query(`INSERT INTO status_suggestion (docket_no, suggestion, why, based_on, model) VALUES ($1,$2,$3,$4::jsonb,$5)`,
    [docket, a.next_step.trim().slice(0, 1000), a.why?.trim().slice(0, 500) || null, JSON.stringify(last), SUGGEST_MODEL]);
  return { suggestion: a.next_step.trim(), why: a.why?.trim() ?? '' };
}
