// Phase 1b: reads order-copy mails from the order mailbox. Read-only (gmail.readonly scope): nothing is sent, moved,
// labelled or deleted. Uses the app's Google service account with domain-wide delegation to that one mailbox, granted
// by the Workspace admin (docs/order-mail-setup.md).
import { google, type gmail_v1 } from "googleapis";

export type MailFile = { name: string; mimeType: string; size: number; data?: Buffer };
export type Mail = { gmailId: string; threadId: string; receivedAt: Date; sender: string; subject: string; text: string; files: MailFile[] };

/** Files the reader can look at: PDFs and photos. Others are listed but not read. */
const READABLE = /^(application\/pdf|image\/(jpeg|png|webp|gif))$/;
const MAX_FILE = 15 * 1024 * 1024;
const MAX_FILES = 5;

export function mailConfig() {
  const mailbox = process.env.ORDER_MAILBOX?.trim();
  // Which mails are order copies, in Gmail search words. Narrow it to the real senders once a sample is seen.
  const query = process.env.ORDER_MAIL_QUERY?.trim() || 'has:attachment {subject:order subject:PO subject:"purchase order" subject:LOA subject:"work order"}';
  return { mailbox, query };
}

function client(mailbox: string): gmail_v1.Gmail {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_KEY?.replace(/\\n/g, "\n");
  if (!email || !key) throw new Error("GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_SERVICE_ACCOUNT_KEY not set");
  const auth = new google.auth.JWT({ email, key, scopes: ["https://www.googleapis.com/auth/gmail.readonly"], subject: mailbox });
  return google.gmail({ version: "v1", auth });
}

/** Ids of the mails matching the query, newest first, up to `limit`. `after` = only mails received after that day. */
export async function listMailIds(mailbox: string, query: string, after: Date | null, limit: number): Promise<string[]> {
  const g = client(mailbox);
  const q = after ? `${query} after:${Math.floor(after.getTime() / 1000) - 86_400}` : query;
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const res = await g.users.messages.list({ userId: "me", q, maxResults: Math.min(100, limit - ids.length), pageToken });
    ids.push(...(res.data.messages ?? []).flatMap((m) => (m.id ? [m.id] : [])));
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken && ids.length < limit);
  return ids;
}

const header = (m: gmail_v1.Schema$Message, name: string) => m.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
const b64 = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
export const strip = (html: string) => html.replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ");

/** One mail: headers, its text, and its PDF and photo attachments (downloaded, within size limits; skipped with files: false). */
export async function readMail(mailbox: string, id: string, { files: withFiles = true } = {}): Promise<Mail> {
  const g = client(mailbox);
  const m = (await g.users.messages.get({ userId: "me", id, format: "full" })).data;
  const parts: gmail_v1.Schema$MessagePart[] = [];
  const walk = (p?: gmail_v1.Schema$MessagePart) => {
    if (!p) return;
    parts.push(p);
    p.parts?.forEach(walk);
  };
  walk(m.payload);
  const plain = parts.filter((p) => p.mimeType === "text/plain" && !p.filename && p.body?.data).map((p) => b64(p.body!.data!).toString("utf8"));
  const html = parts.filter((p) => p.mimeType === "text/html" && !p.filename && p.body?.data).map((p) => strip(b64(p.body!.data!).toString("utf8")));
  const files: MailFile[] = [];
  for (const p of parts.filter((x) => x.filename)) {
    const f: MailFile = { name: p.filename!, mimeType: p.mimeType ?? "", size: p.body?.size ?? 0 };
    if (withFiles && READABLE.test(f.mimeType) && f.size <= MAX_FILE && files.filter((x) => x.data).length < MAX_FILES) {
      const data = p.body?.data ?? (p.body?.attachmentId ? (await g.users.messages.attachments.get({ userId: "me", messageId: id, id: p.body.attachmentId })).data.data : null);
      if (data) f.data = b64(data);
    }
    files.push(f);
  }
  return {
    gmailId: m.id!,
    threadId: m.threadId ?? m.id!,
    receivedAt: new Date(Number(m.internalDate ?? Date.now())),
    sender: header(m, "From"),
    subject: header(m, "Subject") || "(no subject)",
    text: (plain.length ? plain : html).join("\n").slice(0, 20_000),
    files,
  };
}

/** Link that opens the mail in the mailbox owner's Gmail. */
export const mailUrl = (gmailId: string) => `https://mail.google.com/mail/u/0/#all/${gmailId}`;
