// One mail of the sender's Sent folder, sent to us by the mail app (user, 16-Dec-26): POST /api/enquiry/mail-feed with x-api-key.
// Puja's rule (15-Dec-26): a sent mail whose To / Cc / Bcc has an entry address is an enquiry, and the client's own mail inside the
// forward is that enquiry: party, date and subject come from it. The format and its limits: docs/enquiry-mail-feed.md.
import { createHash } from "node:crypto";
import { extractText } from "unpdf";
import * as XLSX from "xlsx";
import { z } from "zod";
import { strip } from "../mail/gmail.ts";
import { docxBlocks } from "../gtp/preview.ts";
import { looseText } from "../gtp/read-any.ts";
import type { FeedThread } from "./mail-match.ts";
import { emailsIn } from "./mail-match.ts";
import type { Db } from "./sql.ts";
import { sameSecret } from "./sync/job-auth.ts";

export const feedAuthorized = (req: Request) => sameSecret(req.headers.get("x-api-key"), process.env.ENQUIRY_FEED_API_KEY);

const text = z.string().nullish().transform((v) => v ?? "");
const people = z.array(z.string().max(500)).max(200).nullish().transform((v) => v ?? []);
export const SentMail = z.object({
  message_id: z.string().trim().min(1).max(500), thread_id: text, from: z.string().min(3).max(500), to: people, cc: people, bcc: people, subject: text,
  date: z.string().regex(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?/, { error: "use YYYY-MM-DD HH:MM:SS", abort: true }).refine((v) => !Number.isNaN(Date.parse(v)), "no such date"),
  body_text: text, body_html: text,
  files: z.array(z.object({ name: z.string().min(1).max(300), content_type: text, size: z.number().nullish(), inline: z.boolean().nullish(), content_base64: z.string().nullish() })).max(50).nullish().transform((v) => v ?? []),
});
export type SentMail = z.infer<typeof SentMail>;

/** laserentryone@ (Gmail ignores the dots of laserentry.one@) or our own enquiry@; a client's enquiry@ is not ours. */
const isEntry = (email: string) => { const [name, domain] = email.split("@"); return name.replace(/\./g, "") === "laserentryone" || (name === "enquiry" && domain === "laserpowerinfra.com"); };
export const toEntry = (m: Pick<SentMail, "to" | "cc" | "bcc">) => [...m.to, ...m.cc, ...m.bcc].flatMap(emailsIn).some(isEntry);

/** Our own people: the group's domains, and the desks' Gmail addresses (laserentry.one@, enquiry5.laserpowerinfra@, lasertender.one@). */
const isOurs = (email: string) => /@(laserpowerinfra|gmdalui)\./.test(email) || /^[^@]*laser(entry|tender|power)[^@]*@gmail\.com$/.test(email.replace(/\.(?=[^@]*@)/g, ""));

export type Original = { from: string; email: string; date: string | null; subject: string | null };
/** "Tue, Dec 16, 2026 at 3:20 PM" or "16 December 2026 15:20" as YYYY-MM-DD HH:MM:SS, as written. Anything else: null. */
function written(s: string): string | null {
  const t = Date.parse(`${s.replace(/[*\u202f\u00a0]/g, " ").replace(/\bat\b/i, " ").replace(/\b(GMT|UTC|IST)\b.*$|[+-]\d{4}\b.*$/i, "").trim()} UTC`);
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 19).replace("T", " ");
}
/** The client's own mail inside a forward or a reply: the first quoted mail that is not from one of us (so a colleague's forward in between is passed over). */
export function originalMail(body: string): Original | null {
  const lines = body.split(/\r?\n/).map((l) => l.replace(/^[>\s*]+/, "").replace(/\*/g, "").trim());
  for (let i = 0; i < lines.length; i++) {
    const head = /^From:\s*(.*)/i.exec(lines[i]);
    if (head) {
      // the header lines up to the first empty one; a long value runs on to the next line
      const f: Record<string, string> = {};
      let key = "from";
      f.from = head[1];
      for (const l of lines.slice(i + 1, i + 25)) {
        if (!l) break;
        const h = /^(Date|Sent|Subject|To|Cc|Reply-To|Importance|Attachments):\s*(.*)/i.exec(l);
        if (h) f[(key = h[1].toLowerCase())] = h[2];
        else f[key] += ` ${l}`;
      }
      const email = emailsIn(f.from)[0];
      if (!email || isOurs(email) || !(f.date || f.sent || f.subject || f.to)) continue;
      return { from: f.from.trim(), email, date: written(f.date ?? f.sent ?? ""), subject: f.subject?.trim() || null };
    }
    // a reply: "On Tue, Dec 16, 2026 at 3:20 PM Name <a@b.com> wrote:", often over two lines
    const on = /^On (.+?\d{1,2}:\d{2}(?:\s*[AP]M)?),?\s+(.*?<[^>]+>)\s*wrote:/i.exec(`${lines[i]} ${lines[i + 1] ?? ""}`);
    const email = on && emailsIn(on[2])[0];
    if (email && !isOurs(email)) return { from: on[2].trim(), email, date: written(on[1]), subject: null };
  }
  return null;
}

/** A file's own text, so the AI reads the enquiry inside it; "" when there is none (a scan, a picture, a broken file). */
export async function fileText(name: string, bytes: Uint8Array): Promise<string> {
  try {
    if (/\.pdf$/i.test(name)) return (await extractText(new Uint8Array(bytes))).text.join("\n").trim(); // a copy: the reader empties what it is given
    if (/\.(xlsx|xlsm|xlsb|xls|ods|csv)$/i.test(name)) { const wb = XLSX.read(bytes, { type: "array" }); return wb.SheetNames.map((n) => `${n}\n${XLSX.utils.sheet_to_csv(wb.Sheets[n], { blankrows: false })}`).join("\n").trim(); }
    if (/\.docx$/i.test(name)) return (await docxBlocks(bytes)).map((b) => ("text" in b ? b.text : b.rows.map((r) => r.map((c) => c.text).join(" | ")).join("\n"))).join("\n").trim();
    if (/\.(doc|rtf|odt|txt)$/i.test(name)) return (await looseText(name, bytes)).trim();
  } catch (e) { console.warn("[MailFeed] no text from", name, (e as Error).message); }
  return "";
}

export type Put = (path: string, bytes: Buffer, contentType: string) => Promise<unknown>;
export type Received = { thread: FeedThread; original: boolean; stored: string[]; notStored: { name: string; why: string }[]; noText: string[] };

/**
 * The mail as a feed thread, its files put in the private store. Sending it again changes nothing; the same mail with other files (one
 * too large for one call, sent in parts) or a later mail of the thread adds to what is held. Pictures inside the text (logos) are left out.
 */
export async function receiveMail(db: Db, m: SentMail, put: Put): Promise<Received> {
  const id = (m.thread_id.trim() || m.message_id).slice(0, 200);
  const body = (m.body_text.trim() ? m.body_text : strip(m.body_html).replace(/&lt;/g, "<").replace(/&gt;/g, ">")).trim().slice(0, 60_000);
  const original = originalMail(body);
  const held = (await db.query(`SELECT body, attach_names, attach_links, ocr_text, msg_count, subject, to_char(mail_date, 'YYYY-MM-DD HH24:MI:SS') AS date FROM enquiry_mail WHERE thread_id = $1`, [id])).rows[0];
  const split = (v: unknown) => String(v ?? "").split(",").filter(Boolean);
  const names = split(held?.attach_names), links = split(held?.attach_links);
  const out = { stored: [] as string[], notStored: [] as Received["notStored"], noText: [] as string[] };
  let ocr = String(held?.ocr_text ?? "");
  for (const f of m.files) {
    if (f.inline && /^image\//i.test(f.content_type)) continue;
    const b64 = (f.content_base64 ?? "").replace(/\s+/g, "");
    const bytes = Buffer.from(b64, "base64");
    const why = !b64 ? "no content sent" : !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) ? "content_base64 is not valid" : "";
    if (why) { out.notStored.push({ name: f.name, why }); continue; }
    // names and paths are kept as comma-joined lists, paired by position (as the mail table has always held them)
    const name = f.name.replace(/[,\\/\s\x00-\x1f]+/g, " ").trim() || "file";
    const key = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
    const path = `enquiry-mail/${key(id)}/${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}-${name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-80)}`;
    out.stored.push(f.name);
    if (links.includes(path)) continue;
    await put(path, bytes, f.content_type || "application/octet-stream");
    names.push(name); links.push(path);
    const t = await fileText(name, bytes);
    if (t) ocr = `${ocr}${ocr && "\n\n"}=== ${name} ===\n${t.slice(0, 30_000)}`.slice(0, 120_000);
    else out.noText.push(f.name);
  }
  const later = held && !String(held.body ?? "").includes(body);
  const thread: FeedThread = {
    thread_id: id, kind: "forwarded", matched_on: ["entry address"], date: held?.date ?? original?.date ?? m.date.replace("T", " "), last_updated: m.date.replace("T", " "),
    // no client mail inside: the party stays blank for a person, never the colleague who sent it
    first_from: original?.from ?? "", first_from_email: original?.email ?? "", latest_from: m.from, message_froms: original ? [original.from] : [],
    to_details: m.to.join(", ").slice(0, 4000), cc_details: m.cc.join(", ").slice(0, 4000), subject: (held?.subject || original?.subject || m.subject.replace(/^(\s*(re|fw|fwd)\s*:\s*)+/i, "")).slice(0, 1000), company: "Laser",
    msg_count: (held?.msg_count ?? 1) + (later ? 1 : 0), attach_names: names.join(","), attach_links: links.join(","),
    body: held ? (later ? `${held.body}\n\n--- Later mail, ${m.date} ---\n${body}` : String(held.body ?? "")).slice(0, 120_000) : body, ocr_text: ocr,
  };
  return { thread, original: !!original, ...out };
}

/** The stored files of every mail that has its docket, as that docket's attachments: each once. Run after every mail run. */
export async function annexMailFiles(db: Db): Promise<void> {
  await db.query(`INSERT INTO attachment (docket_no, kind, filename, storage_path, source, uploaded_by)
    SELECT DISTINCT ON (m.docket_no, u.path) m.docket_no, 'Enquiry mail', u.name, u.path, 'mail', 'mail-ingest'
      FROM enquiry_mail m CROSS JOIN LATERAL unnest(string_to_array(m.attach_names, ','), string_to_array(m.attach_links, ',')) u(name, path)
     WHERE m.docket_no IS NOT NULL AND m.attach_links LIKE 'enquiry-mail/%' AND u.path LIKE 'enquiry-mail/%' AND u.name IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM attachment a WHERE a.docket_no = m.docket_no AND a.storage_path = u.path)`);
}
export const isMailFile = (path: string) => /^enquiry-mail\/[a-f0-9]+\/[^/]+$/.test(path);
