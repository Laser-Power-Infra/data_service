// MC and DI mails: reads MC request / approval / MC-no. reply mails and DI request / finance + marketing approval mails from the order mailbox (all sales and marketing mail is
// forwarded there). Read-only towards Gmail. No AI: numbers by the ERP formats, kind by the mail's words (lib/mail/mc.ts).
import type { PrismaClient } from "../generated/prisma/client.ts";
import { listMailIds, mailConfig, readMail } from "./gmail.ts";
import { diKind, topicOf } from "./di.ts";
import { mcKind, numbersIn } from "./mc.ts";

/** Which mails are MC mails, in Gmail search words. Narrow it once a sample thread is seen (MC_MAIL_QUERY). */
export const mcQuery = () =>
  process.env.MC_MAIL_QUERY?.trim() ||
  '{subject:MC subject:"M.C" subject:"manufacturing clearance" "MC no" "MC request" "MC approval" subject:DI subject:"D.I" subject:"dispatch instruction" subject:"despatch instruction"}';
/** Who approves a DI for finance: mail addresses or names, comma-separated (DI_FINANCE_APPROVERS). Else finance words decide. */
const financeSenders = () => (process.env.DI_FINANCE_APPROVERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const PER_RUN = 150; // no AI, so a run can read many; still within the job's time limit
const FIRST_DAYS = 180;

export type McSyncResult = { listed: number; read: number; mcMails: number; failed: number; problem: string | null };

export async function syncMcMails(db: PrismaClient, { now = new Date() } = {}): Promise<McSyncResult> {
  const { mailbox } = mailConfig();
  const result: McSyncResult = { listed: 0, read: 0, mcMails: 0, failed: 0, problem: null };
  if (!mailbox) return { ...result, problem: "ORDER_MAILBOX is not set: no mailbox to read." };
  const last = await db.mcMail.findFirst({ orderBy: { receivedAt: "desc" }, select: { receivedAt: true } });
  const after = last?.receivedAt ?? new Date(now.getTime() - FIRST_DAYS * 86_400_000);
  const ids = await listMailIds(mailbox, mcQuery(), after, 500);
  const known = new Set((await db.mcMail.findMany({ where: { gmailId: { in: ids } }, select: { gmailId: true } })).map((m) => m.gmailId));
  const todo = ids.filter((id) => !known.has(id)).reverse().slice(0, PER_RUN); // oldest first, so a thread reads in order
  result.listed = ids.length;
  for (const id of todo) {
    try {
      const m = await readMail(mailbox, id, { files: false });
      const nums = numbersIn(`${m.subject}\n${m.text}`);
      const topic = topicOf(m.subject) ?? "mc";
      const kind = topic === "di" ? diKind(m.subject, m.text, m.sender, financeSenders()) : mcKind(m.subject, m.text, nums);
      await db.mcMail.upsert({
        where: { gmailId: id },
        create: { gmailId: id, threadId: m.threadId, receivedAt: m.receivedAt, sender: m.sender, subject: m.subject, topic, kind, ...nums, snippet: m.text.trim().slice(0, 400) },
        update: { topic, kind, ...nums, readAt: new Date() },
      });
      result.read++;
      if (kind !== "other") result.mcMails++;
    } catch (e) {
      result.failed++;
      result.problem = `Could not open mail ${id}: ${(e as Error).message}`;
    }
  }
  return result;
}
