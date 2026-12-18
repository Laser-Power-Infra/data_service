// The attachments of the enquiry mails linked to one docket (laser-tender app/api/gtp/docket/route.ts). Read-only.
// Only Laser mails (and mails with no group-company address on them): other group companies' mail is never returned.
// A file is in Google Drive, served by the Match Emails portal (`app: "EMAILS"`, that portal's route), or, for a mail the mail app
// pushed (lib/tender/mail-feed.ts), in our private store (`app: "STORE"`, the store path). Used in-process by AUTO GTP (lib/gtp/auto/sources.ts) and by GET /api/gtp/docket.
import type { PrismaClient } from "../generated/prisma/client.ts";

type MailRow = { thread_id: string; subject: string | null; attach_names: string | null; attach_links: string | null };
export type MailFile = { name: string; path: string; app: "EMAILS" | "STORE"; thread_id: string; subject: string | null };

const split = (s: string | null) => (s ?? "").split(",").map((v) => v.trim()).filter(Boolean);

/** One file per attachment link that carries a Drive id or is a store path; any other link is left out. Pure. */
export function mailFiles(rows: MailRow[]): MailFile[] {
  return rows.flatMap((row) => {
    const names = split(row.attach_names);
    return split(row.attach_links).flatMap((link, i): MailFile[] => {
      if (/^enquiry-mail\/[a-f0-9]+\/[^/]+$/.test(link)) return [{ name: names[i] ?? `attachment-${i + 1}`, path: link, app: "STORE", thread_id: row.thread_id, subject: row.subject }];
      const id = (link.match(/\/d\/([A-Za-z0-9_-]{10,})/) ?? link.match(/[?&]id=([A-Za-z0-9_-]{10,})/))?.[1];
      return id ? [{ name: names[i] ?? `attachment-${i + 1}`, path: `/api/drive-file/${id}`, app: "EMAILS", thread_id: row.thread_id, subject: row.subject }] : [];
    });
  });
}

export const enquiryMailRows = (db: Pick<PrismaClient, "$queryRaw">, docket: string) => db.$queryRaw<MailRow[]>`
  SELECT thread_id, subject, attach_names, attach_links FROM enquiry_mail
  WHERE replace(docket_no, ' ', '') = replace(${docket}, ' ', '')
    AND (company IS NULL OR company IN ('Laser', 'Outsider'))
  ORDER BY mail_date ASC NULLS LAST LIMIT 100`;

export const enquiryMailFiles = async (db: Pick<PrismaClient, "$queryRaw">, docket: string) => mailFiles(await enquiryMailRows(db, docket));
