// The WhatsApp log (user, 16-Dec-26; shown on /admin/whatsapp): each message sent (notify.ts withNotifier) and each reply we matched to an
// ask, with the small model's reading (followup.ts handleReply). Messages of anyone we did not ask stay unsaved. Logging never stops a send.
import type { WhatsAppNotification } from "./allocation-reminder.ts";
import type { Inbound, Verdict } from "./followup.ts";
import type { Db } from "./sql.ts";

const safely = (what: string, run: Promise<unknown>) => run.then(() => {}, (e) => console.error(`[WhatsAppLog] ${what}`, e));

/** ok = the message queue took it; whether WhatsApp delivered it is not reported back. A message naming several dockets has none of its own. */
export function logSent(db: Db, m: WhatsAppNotification, ok: boolean, manager: string): Promise<void> {
  const dockets = [...new Set(m.text.match(/\bENQ-\d[\w-]*/g) ?? [])];
  return safely("sent", db.query(`INSERT INTO whatsapp_log (direction, phone, person, docket, text, message_id, ok, result)
      VALUES ('sent', $1, coalesce((SELECT string_agg(name, ' / ' ORDER BY name) FROM tender_assignee WHERE right(regexp_replace(phone, '\\D', '', 'g'), 10) = right($1, 10)), $2), $3, $4, $5, $6, $7)`,
    [m.recipient.to, m.recipient.to === manager ? "Manager" : null, dockets.length === 1 ? dockets[0] : null, m.text, m.id, ok, ok ? "Handed to WhatsApp" : "Not sent: the message queue did not take it"]));
}

/** A message read again after a failure updates its own line. */
export function logReply(db: Db, m: Inbound, ask: { person: string; docket: string }, v: Verdict, result: string, ok: boolean): Promise<void> {
  return safely("reply", db.query(`INSERT INTO whatsapp_log (at, direction, phone, person, docket, text, message_id, ok, result, verdict, ai_status, ai_note, reverse_auction, lost_still_scope, no_contact)
      VALUES ($1, 'received', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
      ON CONFLICT (message_id) DO UPDATE SET ok = EXCLUDED.ok, result = EXCLUDED.result, verdict = EXCLUDED.verdict, ai_status = EXCLUDED.ai_status, ai_note = EXCLUDED.ai_note,
        reverse_auction = EXCLUDED.reverse_auction, lost_still_scope = EXCLUDED.lost_still_scope, no_contact = EXCLUDED.no_contact`,
    [m.at ?? new Date(), m.from, ask.person, ask.docket, m.text, m.messageId, ok, result, v.verdict, v.status, v.note, v.reverseAuction, v.lostStillScope, v.noContact]));
}
