// Enquiry follow-up asks and WhatsApp replies (user, 15-Dec-26). Each person is asked about ONE docket (readFollowups) and the next
// is asked only after a reply that a small model judges a real answer. Every ask is a row of enquiry_followup (the record). Each
// job run re-sends a waiting ask once 20 minutes have passed with no reply; when that second message also has no reply for 20
// minutes the manager is told once, and the same message keeps going to the person every 20 minutes, headed "escalated to your
// manager", until they reply or the Status is filled (user, 16-Dec-26; before: dropped for the next docket).
// Replies are read by each job run from Evolution's RabbitMQ queue of the reminder-bot WhatsApp the asks go out on (readReplies),
// or posted to /api/whatsapp/inbound; the status they give is saved to the docket with updateField.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { gtpEnv } from "../gtp/env.ts";
import { followupMessages, noQuotation, toWhatsAppNumber, type WhatsAppNotification } from "./allocation-reminder.ts";
import { MAX_TEXT } from "./enquiry-edit.ts";
import type { MessagesClient } from "./mail-extract.ts";
import type { Db } from "./sql.ts";
import { logReply } from "./whatsapp-log.ts";

export type Publish = (payload: WhatsAppNotification) => Promise<boolean>;
export type Save = (actor: string, docket: string, field: "status" | "reverseAuction" | "lostStillScope", value: string) => Promise<{ success: boolean; error?: string }>;
export interface Deps { db: Db; publish: Publish; save: Save; now?: Date }
export type Ask = { id: string; person: string; phone: string; docket: string; sends: number; first_sent_at: Date; last_sent_at: Date; reply_at: Date | null; escalated_at: Date | null; test: boolean; no_response_count: number; resend_after: Date | null; state: string; reply_text: string | null };

const RESEND_MS = 18 * 60_000; // every 20-minute run: a run seconds early must not skip to the next one (8 of 21 re-sends went after 40 minutes)
const FIRST_HOUR = 10; // India time: nothing is sent to anyone before 10 am (user, 16-Dec-26)
/** 9 am India time the next day: ready before that day's first send at 10 am (no runs on Sunday, so Monday's). */
export function nextDayMorning(now: Date): Date {
  const ist = new Date(now.getTime() + 330 * 60_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1, 9, 0) - 330 * 60_000);
}
/** Puja Agarwal, the manager told about unanswered and negative follow-ups (user, 15-Dec-26). */
export const escalateTo = () => process.env.FOLLOWUP_ESCALATE_TO?.trim() || "918820044755";

const whatsapp = (to: string, text: string): WhatsAppNotification => ({ id: randomUUID(), version: 1, notification_platform: "whatsapp", type: "whatsapp_text", recipient: { to }, text });

/** One WhatsApp to the manager about an ask; a test ask's goes to its own test phone, so the manager is not messaged in tests. */
async function escalate(d: Deps, now: Date, ask: Ask, why: string, party: string | null, reply?: string, note?: string) {
  const text = `*Enquiry follow-up: please check*\nWhy: ${why}\nDocket: ${ask.docket}\nParty: ${party ?? "-"}\nPerson: ${ask.person}` +
    (reply ? `\nTheir reply: "${reply}"` : "") + (note ? `\nNote: ${note}` : "");
  const ok = await d.publish(whatsapp(ask.test ? ask.phone : escalateTo(), text));
  if (ok) await d.db.query(`UPDATE enquiry_followup SET escalated_at = $2, escalation_note = $3 WHERE id = $1`, [ask.id, now, why]);
  return ok;
}

/**
 * One job run: per person, re-send the waiting ask (20 minutes after the first send; 20 minutes after the second the manager is told, and it goes on every 20 minutes, marked escalated),
 * or ask about the next docket. `to` (with `only`) = a test to another number: its asks are kept apart (test = true).
 */
export async function runFollowups(d: Deps, opt: { only?: string; to?: string | null } = {}) {
  const now = d.now ?? new Date();
  const test = !!opt.to;
  // Status filled on the dashboard meanwhile: that ask is over. One asked again after a "no response" reply holds that reply as
  // its Status: over only when the Status is changed from it.
  await d.db.query(`UPDATE enquiry_followup f SET state = 'closed' FROM "SmartsheetTender" t
                     WHERE f.state = 'waiting' AND t."docketNumber" = f.docket AND NULLIF(btrim(t.status), '') IS NOT NULL
                       AND (f.resend_after IS NULL OR btrim(t.status) IS DISTINCT FROM btrim(f.reply_text))`);
  if (!test && new Date(now.getTime() + 330 * 60_000).getUTCHours() < FIRST_HOUR)
    return { people: 0, sent: [], waiting: [], escalated: [], failed: [], noPhone: [], noQuotation: [] };
  const asks = new Map(((await d.db.query(`SELECT * FROM enquiry_followup WHERE state = 'waiting' AND test = $1`, [test])).rows as Ask[]).map((a) => [a.person, a]));
  // Sent twice and 20 minutes more with no reply: the manager is told once; the person is asked the same docket again below,
  // marked escalated (user, 16-Dec-26). Not told (queue down): tried again next run.
  const escalated: string[] = [];
  for (const [person, a] of asks) {
    if ((opt.only && person !== opt.only) || a.escalated_at || a.sends < 2 || now.getTime() - new Date(a.last_sent_at).getTime() < RESEND_MS) continue;
    if (a.resend_after && now < new Date(a.resend_after)) continue;
    const party = ((await d.db.query(`SELECT "partyName" AS party FROM "SmartsheetTender" WHERE "docketNumber" = $1`, [a.docket])).rows[0]?.party as string | null) ?? null;
    if (!(await escalate(d, now, a, STILL_ASKED, party))) continue;
    a.escalated_at = now;
    escalated.push(`${person}: ${a.docket}`);
  }
  // A docket parked by a "no response" reply comes back from the next morning as the person's next one: never in place of a docket
  // they have not answered yet (user, 16-Dec-26). Not when its Status was changed from that reply, nor after a second "no response"
  // or two unanswered messages.
  const back = (await d.db.query(`SELECT DISTINCT ON (f.person) f.* FROM enquiry_followup f JOIN "SmartsheetTender" t ON t."docketNumber" = f.docket
                                    WHERE f.state = 'closed' AND f.test = $1 AND f.verdict = 'no_response' AND f.no_response_count = 1
                                      AND f.resend_after <= $2 AND btrim(t.status) = btrim(f.reply_text) AND f.escalation_note IS DISTINCT FROM $3
                                    ORDER BY f.person, f.resend_after, f.first_sent_at`, [test, now, NO_REPLY])).rows as Ask[];
  for (const b of back) {
    if (asks.has(b.person) || (opt.only && b.person !== opt.only)) continue;
    await d.db.query(`UPDATE enquiry_followup SET state = 'waiting', sends = 0, escalated_at = NULL WHERE id = $1`, [b.id]); // a new round: escalated afresh if unanswered
    asks.set(b.person, { ...b, state: "waiting", sends: 0, escalated_at: null });
  }
  const skip = new Map<string, Set<string>>();
  for (const r of (await d.db.query(`SELECT person, docket FROM enquiry_followup WHERE state = 'closed' AND test = $1 AND escalation_note = $2`, [test, NO_REPLY])).rows as { person: string; docket: string }[])
    skip.set(r.person, (skip.get(r.person) ?? new Set()).add(r.docket));
  const due = (await followupMessages(d.db, new Map([...asks].map(([p, a]) => [p, a.docket])), skip)).filter((m) => !opt.only || m.name === opt.only);
  const run = { people: due.length, sent: [] as string[], waiting: [] as string[], escalated, failed: [] as string[], noPhone: [] as string[], noQuotation: [] as string[] };
  for (const m of due) {
    let ask = asks.get(m.name);
    if (ask && ask.docket !== m.docket) {
      await d.db.query(`UPDATE enquiry_followup SET state = 'closed' WHERE id = $1`, [ask.id]); // no longer pending for them
      ask = undefined;
    }
    const to = opt.to ? toWhatsAppNumber(opt.to) : m.to;
    const label = `${m.name}: ${m.docket}`;
    if (!to) { run.noPhone.push(m.name); continue; }
    if (ask && ask.resend_after && now < new Date(ask.resend_after)) { run.waiting.push(label); continue; } // "no response": tomorrow
    if (ask && now.getTime() - new Date(ask.last_sent_at).getTime() < RESEND_MS) { run.waiting.push(label); continue; }
    const third = !!ask && ask.sends >= 2;
    if (third && !ask?.escalated_at) { run.waiting.push(label); continue; } // the manager could not be told yet: do not say so
    if (!(await d.publish(whatsapp(to, third ? ESCALATED + m.text : m.text)))) { run.failed.push(label); continue; }
    if (ask) await d.db.query(`UPDATE enquiry_followup SET sends = sends + 1, last_sent_at = $2, phone = $3 WHERE id = $1`, [ask.id, now, to]);
    else await d.db.query(`INSERT INTO enquiry_followup (id, person, phone, docket, sends, first_sent_at, last_sent_at, test) VALUES ($1, $2, $3, $4, 1, $5, $5, $6)`, [randomUUID(), m.name, to, m.docket, now, test]);
    run.sent.push(label);
  }
  if (!test && !opt.only) run.noQuotation = await tellNoQuotation(d, now);
  return run;
}

const NO_QUOTE = "no quotation number for 2 days";
/** Dockets dropped under the rule before 16-Dec-26: still not asked again. */
const NO_REPLY = "no reply after 2 messages";
const STILL_ASKED = "no reply after 2 messages; they are still being asked every 20 minutes";
/** Above the same message once the manager is told (user, 16-Dec-26). */
const ESCALATED = "*ESCALATED TO YOUR MANAGER*\n*This enquiry has been escalated to your manager because you did not respond. You will get this message every 20 minutes until you reply.*\n\n";
/** Asked of the manager; the docket is not sent to the person again (user, 16-Dec-26). */
const NO_CONTACT = "contact number not available. What should be done about this enquiry?";

/**
 * Dockets with no quotation number 2 days after the enquiry date: one WhatsApp to the manager listing the new ones; each is told once
 * (an enquiry_followup row, state closed, escalation_note NO_QUOTE, is the record). They are not sent to the person (readFollowups).
 */
async function tellNoQuotation(d: Deps, now: Date): Promise<string[]> {
  const told = new Set(((await d.db.query(`SELECT docket FROM enquiry_followup WHERE escalation_note = $1`, [NO_QUOTE])).rows as { docket: string }[]).map((r) => r.docket));
  const late = (await noQuotation(d.db, now)).filter((r) => !told.has(r.docket));
  if (!late.length) return [];
  const lines = late.slice(0, 40).map((r) => `${r.docket} - ${r.party ?? "-"} - ${r.allocated} (enquiry ${r.date})`);
  const text = `*Enquiries without a quotation number for 2 days (${late.length})*\n${lines.join("\n")}` + (late.length > 40 ? `\n...and ${late.length - 40} more` : "");
  if (!(await d.publish(whatsapp(escalateTo(), text)))) return [];
  for (const r of late)
    await d.db.query(`INSERT INTO enquiry_followup (id, person, phone, docket, sends, first_sent_at, last_sent_at, state, escalated_at, escalation_note) VALUES ($1, $2, '', $3, 0, $4, $4, 'closed', $4, $5)`,
      [randomUUID(), r.allocated, r.docket, now, NO_QUOTE]);
  return late.map((r) => r.docket);
}

// ── Replies ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** at: when it was sent on WhatsApp (Evolution's messageTimestamp), so a message read again by a later run is not judged twice.
 *  docket: the one in the follow-up message they replied to (WhatsApp's quoted message), when they used Reply. */
export interface Inbound { from: string; text: string; messageId: string | null; at?: Date; docket?: string }

/** `{ from, text, messageId? }`, or an Evolution API "messages.upsert" webhook. null = nothing to read (own message, group, no text). */
export function parseInbound(body: unknown): Inbound | null {
  const b = body as Record<string, any> | null; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (b?.event === "messages.upsert") {
    const key = b.data?.key ?? {};
    if (key.fromMe === true || String(key.remoteJid ?? "").endsWith("@g.us")) return null;
    // remoteJidAlt first (remoteJid may be a @lid id), but whichever is the phone jid wins.
    const jid: string = [key.remoteJidAlt, key.remoteJid].find((j) => String(j ?? "").endsWith("@s.whatsapp.net")) ?? key.remoteJidAlt ?? key.remoteJid ?? "";
    const text = b.data?.message?.conversation ?? b.data?.message?.extendedTextMessage?.text;
    const ts = Number(b.data?.messageTimestamp);
    const quoted = (b.data?.contextInfo ?? b.data?.message?.extendedTextMessage?.contextInfo)?.quotedMessage;
    const docket = String(quoted?.conversation ?? quoted?.extendedTextMessage?.text ?? "").match(/^\*Follow-up needed: (ENQ-[\w-]+)/m)?.[1];
    return typeof text === "string" && text.trim()
      ? { from: jid.split("@")[0].split(":")[0], text: text.trim(), messageId: typeof key.id === "string" ? key.id : null, ...(ts > 0 ? { at: new Date(ts * 1000) } : {}), ...(docket ? { docket } : {}) }
      : null;
  }
  if (typeof b?.from !== "string" || typeof b?.text !== "string" || !b.text.trim()) return null;
  return { from: b.from, text: b.text.trim(), messageId: typeof b.messageId === "string" ? b.messageId : null };
}

/**
 * The ask a message from this phone answers (last 10 digits compared, so 98..., 9198... and +91 98... all match): the docket they
 * replied to, also when it is no longer waiting (a late answer is kept, user, 16-Dec-26); without one, the waiting ask.
 */
export async function askAnswered(db: Db, from: string, docket?: string): Promise<Ask | null> {
  const tail = from.replace(/\D/g, "").slice(-10);
  if (tail.length < 10) return null;
  const { rows } = await db.query(`SELECT * FROM enquiry_followup WHERE right(phone, 10) = $1 AND CASE WHEN $2::text IS NULL THEN state = 'waiting' ELSE docket = $2 END
                                     ORDER BY (state = 'waiting') DESC, last_sent_at DESC LIMIT 1`, [tail, docket ?? null]);
  return (rows[0] as Ask) ?? null;
}

export const Verdict = z.object({
  verdict: z.enum(["update", "no_reply", "no_response", "issue"]),
  status: z.string().nullable(),
  reverseAuction: z.enum(["yes", "no"]).nullable(),
  lostStillScope: z.enum(["Lost", "Still Scope"]).nullable(),
  noContact: z.boolean(),
  note: z.string(),
});
export type Verdict = z.infer<typeof Verdict>;

export const JUDGE_MODEL = "claude-haiku-5-5"; // the "mini llm" (user, 15-Dec-26)
export const COULD_NOT_JUDGE = "could not be judged automatically";
const JUDGE_SYSTEM = `You read one WhatsApp reply from a sales person who was asked for the current status of one sales enquiry (docket).
Return JSON only:
- verdict:
  "no_reply" ONLY when the message carries no information about the enquiry at all: a greeting, "ok", "thanks", "noted", "will check", "busy", an emoji, a question back.
  Anything else they say about the enquiry is an answer, however short or informal: "done", "quoted", "forwarded by X", "regretted as duplicate", "order received" are "update" (or "no_response" / "issue" below).
  "no_response" when the client could not be reached or gave no answer: "NR", "no response", "not responding", "switched off", "not reachable", "not picking up", "call back", "call back later", "call back next day".
  "issue" for a negative outcome or any other problem: still pending, waiting for approval or not getting approval, lost.
  "update" for a clear status of the enquiry.
- status: for "update", "no_response" or "issue", the status in short plain words taken from the reply; null for "no_reply".
- reverseAuction: "yes" or "no" only when the reply says whether a reverse auction applies; else null.
- lostStillScope: "Lost" when the reply says the enquiry is lost, "Still Scope" when it says it is still in scope; else null.
- noContact: true only when the reply says they do not have the client's contact details (phone number, email, contact person's details): "contact no not available", "no contact number", "number not given"; the verdict is then "issue". False when there is a number but no one answered it ("not reachable", "switched off", "contact person not available": "no_response").
- note: one line on why you chose the verdict.`;

export const followupClient = (): MessagesClient => new Anthropic(gtpEnv("ANTHROPIC_API_KEY") ? { apiKey: gtpEnv("ANTHROPIC_API_KEY") } : undefined); // as lib/gtp/auto

/** The judge (client made on use). Any failure (no key, API error, refusal, bad JSON) = "issue", the raw reply kept as the status, so a person looks at it. */
export async function judgeReply(client: () => MessagesClient, reply: string, ctx: { docket: string; party: string | null }): Promise<Verdict> {
  try {
    const res = await client().messages.parse({
      model: JUDGE_MODEL,
      max_tokens: 500,
      thinking: { type: "disabled" },
      system: JUDGE_SYSTEM,
      messages: [{ role: "user", content: `Docket ${ctx.docket}${ctx.party ? `, party ${ctx.party}` : ""}.\nTheir reply:\n${reply}` }],
      output_config: { format: zodOutputFormat(Verdict) },
    });
    const v = Verdict.safeParse(res.parsed_output);
    if (res.stop_reason === "end_turn" && v.success) return v.data.noContact ? { ...v.data, verdict: "issue" } : v.data; // never "no_response": that is asked again
  } catch (e) {
    console.error("[EnquiryFollowup] judge", e);
  }
  return { verdict: "issue", status: reply, reverseAuction: null, lostStillScope: null, noContact: false, note: COULD_NOT_JUDGE };
}

/**
 * A reply to a waiting ask: recorded and judged. no_reply ("ok", "will check") is an answer too: saved, the manager gets it as written, next docket (user, 16-Dec-26).
 * update / issue = the status (and Reverse Auction, Lost / Still Scope when given) saved to the docket, the ask answered,
 * an issue told to the manager, and that person's next docket asked at once. `notify` opens the WhatsApp queue only when needed.
 */
export async function handleReply(d: ReplyDeps, msg: Inbound) {
  let read: { ask: Ask; v: Verdict } | undefined;
  const log = (result: string, ok = true) => (read ? logReply(d.db, msg, read.ask, read.v, result, ok) : undefined);
  try {
    const out = await answerAsk(d, msg, (ask, v) => (read = { ask, v }));
    await log("error" in out && out.error ? out.error : "kept" in out ? "Not saved: the earlier answer is kept" : "Saved as the docket's Status", !("error" in out));
    return out;
  } catch (e) {
    await log(`Failed: ${e instanceof Error ? e.message : String(e)}`, false);
    throw e;
  }
}

type ReplyDeps = Omit<Deps, "publish"> & { client: () => MessagesClient; notify: <T>(fn: (publish: Publish) => Promise<T>) => Promise<T> };

/** `judged` is told how the reply was read, as soon as it is. */
async function answerAsk(d: ReplyDeps, msg: Inbound, judged: (ask: Ask, v: Verdict) => void) {
  // A re-delivered message is not read again: after an answer the next ask waits on the same phone.
  if (msg.messageId && (await d.db.query(`SELECT 1 FROM enquiry_followup WHERE reply_message_id = $1`, [msg.messageId])).rows.length) return { matched: true, duplicate: true };
  const ask = await askAnswered(d.db, msg.from, msg.docket);
  if (!ask) return { matched: false };
  // Sent before this ask first went out, or before the reply already judged: not an answer to it (or read already). The first
  // send, not the last: a reply that comes just before a re-send of the same docket still answers it (user, 15-Dec-26).
  if (msg.at && (msg.at <= new Date(ask.first_sent_at ?? ask.last_sent_at) || (ask.reply_at && msg.at <= new Date(ask.reply_at)))) return { matched: true, duplicate: true };
  const now = d.now ?? new Date();
  const party = ((await d.db.query(`SELECT "partyName" AS party FROM "SmartsheetTender" WHERE "docketNumber" = $1`, [ask.docket])).rows[0]?.party as string | null) ?? null;
  const reply = msg.text.slice(0, MAX_TEXT);
  const v = await judgeReply(d.client, reply, { docket: ask.docket, party });
  judged(ask, v);
  if (v.verdict === "no_reply" && ask.state !== "waiting" && ask.reply_text) {
    // An "ok" / "thanks" after the real answer does not replace that answer in Status.
    await d.db.query(`UPDATE enquiry_followup SET reply_at = $2, reply_message_id = $3 WHERE id = $1`, [ask.id, msg.at ?? now, msg.messageId]);
    return { matched: true, docket: ask.docket, verdict: v.verdict, note: v.note, kept: true };
  }
  // Marked as read only once its Status is saved: when the save fails, the message is sent here again and must not look read.
  const read = () => d.db.query(`UPDATE enquiry_followup SET reply_text = $2, reply_at = $3, reply_message_id = $4, verdict = $5, verdict_note = $6 WHERE id = $1`,
    [ask.id, reply, msg.at ?? now, msg.messageId, v.verdict, v.note]);

  const actor = `${ask.person} (WhatsApp reply)`;
  if (v.verdict === "no_response") {
    // Saved as the latest update; asked again tomorrow; the second time the manager is told and the person moves on (user, 15-Dec-26).
    const r = await d.save(actor, ask.docket, "status", reply);
    if (!r.success) return { matched: true, docket: ask.docket, verdict: v.verdict, error: `status not saved: ${r.error}` };
    await read();
    if (ask.state !== "waiting" && Number(ask.no_response_count) > 0) return { matched: true, docket: ask.docket, verdict: v.verdict, note: v.note }; // said again while parked
    const count = Number(ask.no_response_count ?? 0) + 1;
    if (count < 2) {
      // Parked till the morning (runFollowups brings it back); the person gets their next docket now (user, 15-Dec-26).
      await d.db.query(`UPDATE enquiry_followup SET no_response_count = $2, resend_after = $3, state = 'closed' WHERE id = $1`, [ask.id, count, nextDayMorning(now)]);
      const next = await d.notify((publish) => runFollowups({ ...d, publish, now }, { only: ask.person, to: ask.test ? ask.phone : null }));
      return { matched: true, docket: ask.docket, verdict: v.verdict, note: v.note, again: nextDayMorning(now), next };
    }
    await d.db.query(`UPDATE enquiry_followup SET no_response_count = $2, state = 'closed' WHERE id = $1`, [ask.id, count]);
    const next = await d.notify(async (publish) => {
      const dp = { ...d, publish, now };
      await escalate(dp, now, ask, "no response from the client twice", party, reply, v.note);
      return runFollowups(dp, { only: ask.person, to: ask.test ? ask.phone : null });
    });
    return { matched: true, docket: ask.docket, verdict: v.verdict, note: v.note, escalated: true, next };
  }
  // Status = their reply as they wrote it (user, 15-Dec-26); the judge only fills Reverse Auction and Lost / Still Scope.
  const saves = [["status", reply], ["reverseAuction", v.reverseAuction], ["lostStillScope", v.lostStillScope]] as const;
  for (const [field, value] of saves) {
    if (!value) continue;
    const r = await d.save(actor, ask.docket, field, value);
    if (!r.success) return { matched: true, docket: ask.docket, verdict: v.verdict, error: `${field} not saved: ${r.error}` }; // stays waiting
  }
  await read();
  await d.db.query(`UPDATE enquiry_followup SET state = 'answered' WHERE id = $1`, [ask.id]);
  const next = await d.notify(async (publish) => {
    const dp = { ...d, publish, now };
    if (v.verdict === "no_reply") await escalate(dp, now, ask, "unsure reply, no clear status", party, reply, v.note);
    if (v.verdict === "issue") await escalate(dp, now, ask, v.noContact ? NO_CONTACT : v.note === COULD_NOT_JUDGE ? "reply could not be judged automatically" : "negative or pending reply", party, reply, v.note);
    return runFollowups(dp, { only: ask.person, to: ask.test ? ask.phone : null });
  });
  return { matched: true, docket: ask.docket, verdict: v.verdict, note: v.note, next };
}

// ── Reading replies from RabbitMQ ──────────────────────────────────────────────────────────────────────────────────────

/** Hands each queued WhatsApp event to `each` (notify.ts readReplyQueue); returns how many were read. */
export type ReplyQueue = (each: (body: unknown) => Promise<void>) => Promise<number>;

/**
 * Every message reminder-bot received since the last run, from Evolution's queue (only that number publishes to it). Kept: a
 * one-to-one text from a phone we asked, sent after that ask (handleReply); groups, our own messages and every other
 * sender are dropped unsaved.
 */
export async function readReplies(d: Parameters<typeof handleReply>[0], queue: ReplyQueue) {
  const answered: unknown[] = [];
  const read = await queue(async (body) => {
    const m = parseInbound(body);
    if (!m) return;
    const out = await handleReply(d, m);
    if (out.matched && !("duplicate" in out)) answered.push(out);
  });
  return { read, answered };
}
