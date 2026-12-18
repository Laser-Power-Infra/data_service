// The final GTP goes out as one PDF attachment, as the technical team sends it today (Puja, 15-Dec-26; reference mails:
// ENQ-22412 ARS Trading 15-Dec-26 "GTP and CSD - 22412 - 1C HT XLPE Al Armoured 11kV and 33kV.pdf", Solar DC cable 11-Dec-26,
// Adani PO 23131724 10-Nov-26): a reply on the docket's own thread to the account holder, the standard CC list, a short body naming
// the docket, party and items, and the reviewer's instructions to modify (if any) above the signature.
import type { Db } from "./sql.ts";
import { requiredSql } from "./item-docs-rules.ts";
import { writeBlock, type Fail, type GtpUser } from "../gtp/desk.ts";
import { gtpEnv } from "../gtp/env.ts";
import type { GenerateResult } from "../gtp/generate-for-record.ts";

/** Who the technical team copies on every GTP / CSD mail (reference mails above). */
export const GTP_MAIL_CC = [
  "techsupport@laserpowerinfra.com", "soumyashree@laserpowerinfra.com", "enquiry@laserpowerinfra.com", "sunil.sharma@laserpowerinfra.com",
  "devesh@laserpowerinfra.com", "sambhu@laserpowerinfra.com", "praveen.paul@laserpowerinfra.com",
];

export interface GtpMail { docket: string; to: string[]; cc: string[]; subject: string; body: string; attachmentName: string; note: string; /** The draft the PDF is made from; Send refuses when a newer one exists. */ runId: string | null; /** The last mail of this docket's GTP; null = none yet. */ sent: SentMail | null }
/** `confirmed` false: n8n did not answer, so the mail may or may not have gone. `current`: it carried the newest draft. */
export interface SentMail { to: string; at: string; confirmed: boolean; current: boolean }

const shortDocket = (d: string) => d.match(/ENQ-?\s*(\d+)/i)?.[1] ?? d;
const fileSafe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);

const runAndSent = async (db: Db, recordId: string): Promise<{ runId: string | null; codes: string[]; titles: string[]; sent: SentMail | null }> => {
  const run = (await db.query(
    `SELECT r."id", jsonb_path_query_array(r."result", '$.items[*].erpCode') AS codes, jsonb_path_query_array(r."result", '$.items[*].title') AS titles
       FROM gtp_auto_run r WHERE r."recordId" = $1 AND r."status" = 'done' ORDER BY r."createdAt" DESC LIMIT 1`, [recordId])).rows[0];
  const m = (await db.query(
    `SELECT "sentTo" AS "to", to_char("createdAt", 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, "messageId" IS NOT NULL AS confirmed,
            "createdAt" >= (SELECT max(r."createdAt") FROM gtp_auto_run r WHERE r."recordId" = $1 AND r."status" = 'done') AS current
       FROM gtp_mail WHERE "recordId" = $1 AND "stage" = 'client' ORDER BY "createdAt" DESC LIMIT 1`, [recordId])).rows[0];
  const texts = (v: unknown) => (Array.isArray(v) ? v : []).map((s) => String(s ?? "").trim()).filter(Boolean);
  return { runId: run?.id ?? null, codes: texts(run?.codes).map((c) => c.toUpperCase()), titles: texts(run?.titles), sent: m ? { to: m.to ?? "", at: m.at, confirmed: m.confirmed, current: !!m.current } : null };
};

/** `recordId`: the docket's GTP record, whose newest draft is the attachment. */
export async function draftGtpMail(db: Db, docket: string, instructions = "", recordId = ""): Promise<GtpMail | null> {
  const e = (await db.query(
    `SELECT e.docket_no, e.party_name, e.account_holder,
            (SELECT u.email FROM users u WHERE lower(btrim(u.name)) = lower(btrim(e.account_holder)) LIMIT 1) AS holder_email,
            jsonb_agg(DISTINCT jsonb_build_object('name', coalesce(nullif(btrim(split_part(i.propose_erp_item, '@', 1)), ''), btrim(i.party_item_name)), 'erp', upper(i.propose_erp_item))) AS lines,
            bool_or(${requiredSql("CSD")}) AS csd
       FROM enquiry e LEFT JOIN enquiry_item i ON i.docket_no = e.docket_no AND i.deleted_at IS NULL
      WHERE e.docket_no = $1 AND e.deleted_at IS NULL GROUP BY e.docket_no, e.party_name, e.account_holder`, [docket])).rows[0];
  if (!e) return null;
  const { runId, codes, titles, sent } = await runAndSent(db, recordId);
  const lines: { name: string | null; erp: string | null }[] = (e.lines ?? []).filter((l: { name: string | null }) => l.name);
  // A draft can be of one item line only: the mail names the items that are in the PDF.
  const inPdf = lines.filter((l) => codes.some((c) => l.erp?.includes(c)));
  const items = [...new Set(inPdf.length ? inPdf.map((l) => l.name!) : titles.length ? titles : lines.map((l) => l.name!))];
  const missing = inPdf.length ? new Set(lines.map((l) => l.name)).size - items.length : 0;
  const itemText = items.length <= 3 ? items.join(" / ") : `${items.slice(0, 3).join(" / ")} and ${items.length - 3} more`;
  // The PDF holds the GTP only, so the mail names only that.
  // shortcut: a docket's CSD is not in the PDF, add it when the sending flow takes a second file or a merged PDF.
  const what = "GTP";
  const name = `GTP - ${shortDocket(e.docket_no)} - ${fileSafe(itemText || "items")}.pdf`;
  const extra = instructions.trim() ? `\n\nPlease note:\n${instructions.trim()}` : "";
  return {
    docket: e.docket_no, to: e.holder_email ? [e.holder_email] : [], cc: GTP_MAIL_CC, runId, sent,
    subject: `${e.docket_no} - ${what} - ${e.party_name ?? ""}`.trim(),
    body: `Dear Sir,\n\nPFA the ${what} against Docket No. ${e.docket_no} (M/s ${e.party_name ?? ""}) for ${itemText || "the enquired items"}.${extra}\n\nRegards,`,
    attachmentName: name,
    note: [
      e.holder_email ? "" : `No login found for account holder "${e.account_holder ?? ""}": add the To address.`,
      e.csd ? "This docket also needs the CSD: it is not in this PDF, send it separately." : "",
      missing > 0 ? `${missing} more item(s) of this docket are not in this GTP.` : "",
      "It goes as a new mail, not as a reply on the enquiry thread.",
    ].filter(Boolean).join(" "),
  };
}

// ---------------------------------------------------------------- send, through n8n (user, 17-Dec-26)
export type GtpMailOut = { to: string; cc: string; subject: string; message: string; pdf: Uint8Array; fileName: string };
/** n8n said no, so nothing was sent. Any other failure leaves it open whether the mail went. */
export class MailRefused extends Error {}
const fail = (error: string, status = 400): Fail => ({ ok: false, status, error });

const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
/** "a@x.com; b@y.com" -> "a@x.com, b@y.com"; null when any address is malformed. */
function addresses(raw: unknown): string | null {
  const list = String(raw ?? "").split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  return list.every((a) => EMAIL.test(a)) ? list.join(", ") : null;
}

/**
 * Mails the GTP of the docket's newest draft as a PDF, only on a person's click and with the edit.gtp right. The mail is written on
 * gtp_mail before it goes, so one that went is never without its record; it is confirmed once n8n gives the message id.
 */
export async function sendFinalGtp(
  db: Db, user: GtpUser, body: Record<string, unknown>,
  deps: { generate: (recordId: string, format: "pdf", orientation: "portrait", source: "auto") => Promise<GenerateResult>; send: (mail: GtpMailOut) => Promise<string> },
): Promise<{ ok: true; sent: SentMail } | Fail> {
  const no = writeBlock(user);
  if (no) return no;
  const { recordId } = body;
  if (!recordId || typeof recordId !== "string") return fail("Missing recordId");
  const to = addresses(body.to), cc = addresses(body.cc), subject = String(body.subject ?? "").replace(/\s+/g, " ").trim(), message = String(body.message ?? "").trim();
  if (!to || cc === null) return fail("Check the To and CC addresses.");
  if (!subject || !message) return fail("Subject and message are required.");
  const again = body.again === true;
  const twice = (s: SentMail) => fail(`This GTP was already mailed to ${s.to}${s.confirmed ? "" : " (not confirmed by n8n: check Sent mail)"}. Open the Mail window again to send it once more.`, 409);
  const check = async () => {
    const { runId, sent } = await runAndSent(db, recordId);
    if (!runId) return fail("This docket has no finished AUTO GTP yet.", 409);
    if (runId !== body.runId) return fail("A newer GTP was made since this window was opened. Check it, then open the Mail window again.", 409);
    return sent?.current && !again ? twice(sent) : null;
  };
  const stop = await check();
  if (stop) return stop;
  const made = await deps.generate(recordId, "pdf", "portrait", "auto");
  if (!made.ok) return made;
  const stopNow = await check(); // making the PDF takes a while: someone else may have sent it, or a new draft may be there
  if (stopNow) return stopNow;
  const pdf = new Uint8Array(made.buffer);
  const fileName = `${fileSafe(String(body.attachmentName ?? "").replace(/\.pdf$/i, "")) || made.filename.replace(/\.pdf$/i, "")}.pdf`;
  const id = (await db.query(
    `INSERT INTO gtp_mail ("id", "recordId", "byUser", "stage", "version", "sentTo", "cc", "fileName", "pdf", "createdAt")
     VALUES (gen_random_uuid()::text, $1, $2, 'client', $3, $4, $5, $6, $7, now() AT TIME ZONE 'UTC') RETURNING "id"`,
    [recordId, user!.email, made.version, to, cc, fileName, pdf])).rows[0].id;
  let messageId: string;
  try {
    messageId = await deps.send({ to, cc, subject, message, pdf, fileName });
  } catch (e) {
    console.error("[GTP mail]", e);
    if (!(e instanceof MailRefused)) return fail("n8n did not confirm the mail, so it may have gone. Check Sent mail before you send it again.", 502);
    await db.query(`DELETE FROM gtp_mail WHERE "id" = $1`, [id]);
    return fail(`Not sent: ${e.message}`, 502);
  }
  await db.query(`UPDATE gtp_mail SET "messageId" = $2 WHERE "id" = $1`, [id, messageId]).catch((e) => console.error("[GTP mail] sent, message id not saved", id, e));
  return { ok: true, sent: { to, at: new Date().toISOString(), confirmed: true, current: true } };
}

const toHtml = (t: string) => `<div style="font-family:Arial,sans-serif;font-size:14px">${t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r?\n/g, "<br>")}</div>`;

/** The n8n workflow "Laser GTP – Send Mail": form fields to, cc, subject, html and the file "attachment". */
export async function sendViaN8n(mail: GtpMailOut): Promise<string> {
  const url = gtpEnv("N8N_MAIL_WEBHOOK_URL") ?? process.env.N8N_GTP_MAIL_WEBHOOK_URL, key = gtpEnv("N8N_MAIL_KEY") ?? process.env.N8N_GTP_MAIL_KEY;
  if (!url || !key) throw new MailRefused("GTP_N8N_MAIL_WEBHOOK_URL / GTP_N8N_MAIL_KEY are not set.");
  const form = new FormData();
  for (const [k, v] of Object.entries({ to: mail.to, cc: mail.cc, subject: mail.subject, html: toHtml(mail.message) })) form.append(k, v);
  form.append("attachment", new Blob([new Uint8Array(mail.pdf)], { type: "application/pdf" }), mail.fileName);
  const res = await fetch(url, { method: "POST", headers: { "x-gtp-key": key }, body: form, signal: AbortSignal.timeout(90_000) });
  const out = await res.json().catch(() => null);
  if (res.ok && out?.success) return String(out.messageId ?? "");
  const why = String(out?.error ?? out?.message ?? `n8n answered ${res.status}`).slice(0, 300);
  throw out?.success === false || (res.status >= 400 && res.status < 500) ? new MailRefused(why) : new Error(why);
}
