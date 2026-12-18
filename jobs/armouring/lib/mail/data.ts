// Phase 1b: what the Mails page and the order page read. Server only.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { mailUrl } from "./gmail.ts";
import { OrderCopy } from "./match.ts";

export const MATCHED_ON: Record<string, string> = { contract: "Contract / PO no.", party_size: "Party + size (weaker)", person: "Linked by hand" };

export type MailRow = {
  id: number;
  received: string;
  sender: string;
  subject: string;
  party: string;
  poNo: string;
  contractNo: string;
  status: string;
  orders: string;
  match: string;
  url: string;
  error: string;
  links: { id: number; prodOrder: string; by: string }[];
};

/** "Read" / "Not an order copy" / "Waiting" / "Could not read": a word, never colour alone. */
export const MAIL_STATUS = { read: "Read", notOrder: "Not an order copy", waiting: "Waiting", failed: "Could not read" } as const;

/** "2026-12-07 14:05" in IST: reads plainly and sorts in time order as text. */
const istDate = (d: Date) => d.toLocaleString("sv-SE", { timeZone: "Asia/Kolkata" }).slice(0, 16);

export async function loadMails(db: PrismaClient): Promise<MailRow[]> {
  const mails = await db.orderMail.findMany({ include: { links: { orderBy: { prodOrder: "asc" } } }, orderBy: { receivedAt: "desc" } });
  return mails.map((m) => {
    const copy = OrderCopy.safeParse(m.fields);
    const f = copy.success ? copy.data : null;
    const status = m.status === "read" ? (f?.isOrderCopy ? MAIL_STATUS.read : MAIL_STATUS.notOrder) : m.status === "waiting" ? MAIL_STATUS.waiting : MAIL_STATUS.failed;
    const kinds = [...new Set(m.links.map((l) => (l.by === "job" ? l.matchedOn : "person")))];
    return {
      id: m.id,
      received: istDate(m.receivedAt),
      sender: m.sender,
      subject: m.subject,
      party: f?.party ?? "",
      poNo: f?.poNo ?? "",
      contractNo: f?.contractNo ?? "",
      status,
      orders: m.links.map((l) => l.prodOrder).join(", "),
      match: m.links.length ? kinds.map((k) => MATCHED_ON[k] ?? k).join(" · ") : status === MAIL_STATUS.read ? "Unmatched" : "",
      url: mailUrl(m.gmailId),
      error: m.error ?? "",
      links: m.links.map((l) => ({ id: l.id, prodOrder: l.prodOrder, by: l.by })),
    };
  });
}

/** The order-copy mails traced to one order, newest first. */
export async function mailsForOrder(db: PrismaClient, prodOrder: string) {
  const links = await db.orderMailLink.findMany({ where: { prodOrder }, include: { mail: true }, orderBy: { mail: { receivedAt: "desc" } } });
  return links.map((l) => {
    const copy = OrderCopy.safeParse(l.mail.fields);
    return {
      id: l.id,
      received: istDate(l.mail.receivedAt),
      sender: l.mail.sender,
      subject: l.mail.subject,
      poNo: copy.success ? copy.data.poNo : null,
      files: (l.mail.attachments as { name: string }[]).map((a) => a.name),
      how: l.by === "job" ? `${MATCHED_ON[l.matchedOn]}: ${l.key}` : `Linked by hand by ${l.by}`,
      weak: l.matchedOn === "party_size",
      url: mailUrl(l.mail.gmailId),
    };
  });
}
