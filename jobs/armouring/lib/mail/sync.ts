// Phase 1b: the order-mail sync. Reads new order-copy mails, extracts them, and traces every read mail back to the
// production orders it belongs to. Automatic links are worked out again on every run (orders arrive after their mail);
// links made by a person are kept.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { aiSpendOver } from "../assistant/spend.ts";
import { extractOrderCopy } from "./extract.ts";
import { listMailIds, mailConfig, readMail } from "./gmail.ts";
import { matchOrders, OrderCopy, type OrderForMatch } from "./match.ts";

/** Mails read per run: each costs an AI call, and a run must finish within the job's time limit. */
const PER_RUN = 25;
/** The first run looks back this far. */
const FIRST_DAYS = 180;

export type MailSyncResult = { listed: number; read: number; waiting: number; failed: number; linked: number; problem: string | null };

export async function syncOrderMails(db: PrismaClient, { now = new Date() } = {}): Promise<MailSyncResult> {
  const { mailbox, query } = mailConfig();
  const result: MailSyncResult = { listed: 0, read: 0, waiting: 0, failed: 0, linked: 0, problem: null };
  if (!mailbox) return { ...result, problem: "ORDER_MAILBOX is not set: no mailbox to read." };

  const last = await db.orderMail.findFirst({ orderBy: { receivedAt: "desc" }, select: { receivedAt: true } });
  const after = last?.receivedAt ?? new Date(now.getTime() - FIRST_DAYS * 86_400_000);
  const ids = await listMailIds(mailbox, query, after, 200);
  const known = new Set((await db.orderMail.findMany({ where: { gmailId: { in: ids } }, select: { gmailId: true } })).map((m) => m.gmailId));
  // Mails not read yet (no key or the month's AI limit) are tried again on the next run, before new ones.
  const retry = await db.orderMail.findMany({ where: { status: "waiting" }, select: { gmailId: true }, take: PER_RUN });
  const todo = [...retry.map((m) => m.gmailId), ...ids.filter((id) => !known.has(id)).reverse()].slice(0, PER_RUN);
  result.listed = ids.length;

  const key = process.env.CLAUDE_API_KEY;
  for (const id of todo) {
    let mail;
    try {
      mail = await readMail(mailbox, id);
    } catch (e) {
      result.failed++;
      result.problem = `Could not open mail ${id}: ${(e as Error).message}`;
      continue;
    }
    const base = { threadId: mail.threadId, receivedAt: mail.receivedAt, sender: mail.sender, subject: mail.subject, attachments: mail.files.map(({ name, mimeType, size }) => ({ name, mimeType, size })) };
    const save = (data: { status: string; fields?: object; error?: string | null; costUsd?: number | null }) =>
      db.orderMail.upsert({ where: { gmailId: id }, create: { gmailId: id, ...base, ...data }, update: { ...base, ...data, readAt: new Date() } });
    if (!key || (await aiSpendOver(now))) {
      await save({ status: "waiting", error: key ? "The month's AI limit is reached; read on a later run." : "No AI key set (CLAUDE_API_KEY)." });
      result.waiting++;
      continue;
    }
    try {
      const { fields, costUsd } = await extractOrderCopy(mail, key);
      await save({ status: "read", fields, error: null, costUsd });
      result.read++;
    } catch (e) {
      await save({ status: "failed", error: (e as Error).message.slice(0, 500) });
      result.failed++;
    }
  }
  result.linked = await relinkAll(db);
  return result;
}

/** The orders as the matcher needs them: Club & Run rows with their SFG contract numbers. */
export async function ordersForMatch(db: PrismaClient): Promise<OrderForMatch[]> {
  const [orders, lines] = await Promise.all([
    db.kgpOrder.findMany({ select: { prodOrder: true, party: true, cable: true, sizeSqmm: true, cores: true } }),
    db.kgpOrderLine.findMany({ where: { contractNo: { not: null } }, select: { prodOrder: true, contractNo: true }, distinct: ["prodOrder", "contractNo"] }),
  ]);
  const contracts = new Map<string, string[]>();
  for (const l of lines) contracts.set(l.prodOrder, [...(contracts.get(l.prodOrder) ?? []), l.contractNo!]);
  // Phase 1c: the party PO no. of each contract, from the ERP copy.
  const all = [...new Set(lines.map((l) => l.contractNo!))];
  const pos = await db.salesContractLine.findMany({ where: { contractNo: { in: all }, poNo: { not: null } }, select: { contractNo: true, poNo: true }, distinct: ["contractNo", "poNo"] });
  const poOf = new Map<string, string[]>();
  for (const p of pos) poOf.set(p.contractNo, [...(poOf.get(p.contractNo) ?? []), p.poNo!]);
  return orders.map((o) => {
    const contractNos = contracts.get(o.prodOrder) ?? [];
    return { ...o, contractNos, poNos: contractNos.flatMap((c) => poOf.get(c) ?? []) };
  });
}

/** Works out every automatic link again; links a person made stay. Returns the number of automatic links. */
export async function relinkAll(db: PrismaClient): Promise<number> {
  const [mails, orders] = await Promise.all([db.orderMail.findMany({ where: { status: "read" }, select: { id: true, fields: true } }), ordersForMatch(db)]);
  const links = mails.flatMap((m) => {
    const copy = OrderCopy.safeParse(m.fields);
    if (!copy.success || !copy.data.isOrderCopy) return [];
    return matchOrders(copy.data, orders).map((x) => ({ mailId: m.id, ...x, by: "job" }));
  });
  await db.$transaction(async (tx) => {
    await tx.orderMailLink.deleteMany({ where: { by: "job" } });
    if (links.length) await tx.orderMailLink.createMany({ data: links, skipDuplicates: true }); // a person's link wins
  });
  return links.length;
}
