// Stage 1 from enquiry mails: the terminal's "Enquiry mails" rule, with deterministic keyword rules (no AI call).
// Only Laser's cables / conductors: a mail about GMD, Ceebuild, UIC or Dailmer is skipped. A mail that looks like an
// existing enquiry, or is not clearly a cable / conductor enquiry, gets needsHuman = true with the reason and is never
// made into an enquiry automatically. Only mails sent by an @laserpowerinfra.com address are considered.
//
// Reading is read-only through lib/mail/gmail.ts (gmail.readonly scope: nothing is sent, labelled, moved or marked
// read). The mailbox comes from FLOW_ENQUIRY_MAILBOX (an @laserpowerinfra.com mailbox; never a personal one).
import type { EnquiryRow } from "../types.ts";
import { listMailIds, readMail, type Mail } from "../../mail/gmail.ts";
import { docketKey } from "./terminal.ts";
import { companySender, OTHER_BUSINESS } from "./util.ts";

const ENQUIRY = /\b(enquiry|enquiries|inquiry|rfq|request for (?:quotation|quote|offer|price)|quotation request|price (?:offer|bid|request)|techno[- ]commercial offer|offer (?:request|required)|tender|nit|bid no|e-?tender|gem\/\d{4}|budgetary|requirement of|requirement for)\b/i;
const PRODUCT = /\b(cables?|conductors?|acsr|aaac|aac|htls|ab ?cables?|aerial bunched|xlpe|pvc (?:insulated|cable)|armou?red|un-?armou?red|covered conductor|service cable|control cable|signalling cable|power cable|lt cable|ht cable|\d+(?:\.\d+)?\s*(?:c|core)\s*x\s*\d+|\d+\s*sq\.?\s*mm|sqmm)\b/i;
const OTHER_PRODUCT = /\b(valve|actuator|transformer|switchgear|fencing|structure|pipe|civil work|epc|substation construction|meter|battery|dg set|lighting)\b/i;
const QUOTE_NO = /\bL[QTGBD]\d{2}[YO]-\d{5}\b/i;
const GEM_REF = /GEM\/\d{4}\/[A-Z]\/\d+/i;

export type MailVerdict = {
  gmailId: string;
  receivedAt: string;
  kind: "enquiry" | "needs-human" | "skip";
  why: string;
  row: EnquiryRow | null; // set for "enquiry" and "needs-human"
};

/** What the store already holds, so a mail about an existing enquiry is held for a person. */
export type KnownEnquiries = { dockets: Set<string>; subjects: Set<string>; tenderRefs: Set<string> };

/** Subject without Re:/Fwd: prefixes and extra spaces, lower case: two mails of one thread compare equal. */
export function subjectKey(subject: string): string {
  return subject.replace(/^(\s*(re|fw|fwd|aw)\s*:\s*)+/i, "").replace(/\s+/g, " ").trim().toLowerCase();
}

function enquiryType(s: string): EnquiryRow["type"] {
  if (/budgetary/i.test(s)) return "Budgetary";
  if (/\b(tender|nit|e-?tender|gem\/\d{4}|bid no)\b/i.test(s)) return "Tender";
  if (/\b(purchase|requirement|rfq|request for (?:quotation|quote))\b/i.test(s)) return "Purchase";
  return null;
}

/** The sender's domain when it is a business domain (never a free-mail address). */
function senderDomain(from: string): string | null {
  const m = /@([A-Za-z0-9.-]+\.[a-z]{2,})/i.exec(from);
  const d = m?.[1].toLowerCase() ?? null;
  return d && !/^(gmail|googlemail|yahoo|ymail|outlook|hotmail|live|rediffmail|icloud|aol|proton(mail)?)\./.test(d) ? d : null;
}

/** The rule itself. Pure: give it a mail and what is already known. */
export function classifyEnquiryMail(mail: Pick<Mail, "gmailId" | "receivedAt" | "sender" | "subject" | "text" | "files">, known: KnownEnquiries): MailVerdict {
  const receivedAt = mail.receivedAt.toISOString();
  const base = { gmailId: mail.gmailId, receivedAt };
  const sender = companySender(mail.sender);
  if (sender === "external" || !sender) return { ...base, kind: "skip", why: "Not sent by an @laserpowerinfra.com address", row: null };
  const files = mail.files.map((f) => f.name).join(" ");
  const all = `${mail.subject}\n${mail.text.slice(0, 8000)}\n${files}`;
  if (OTHER_BUSINESS.test(`${mail.subject} ${files}`) || OTHER_BUSINESS.test(mail.text.slice(0, 2000))) return { ...base, kind: "skip", why: "GMD / Ceebuild / UIC / Dailmer mail: not read in", row: null };
  if (!ENQUIRY.test(all)) return { ...base, kind: "skip", why: "Not an enquiry", row: null };

  const tenderRefNo = GEM_REF.exec(all)?.[0].toUpperCase() ?? null;
  const docket = docketKey(/\bENQ[\s-]*\d{4,6}(?:-\d{2}-\d{2})?/i.exec(all)?.[0]);
  const reasons: string[] = [];
  if (docket) reasons.push(`mentions docket ${docket}${known.dockets.has(docket) ? " (already in the terminal)" : ""}`);
  if (QUOTE_NO.test(all)) reasons.push(`mentions quotation ${QUOTE_NO.exec(all)![0].toUpperCase()}`);
  if (known.subjects.has(subjectKey(mail.subject))) reasons.push("same subject as an existing enquiry");
  if (tenderRefNo && known.tenderRefs.has(tenderRefNo)) reasons.push(`tender ${tenderRefNo} is already an enquiry`);
  const product = PRODUCT.test(all);
  if (!product) reasons.push(OTHER_PRODUCT.test(all) ? "names products that are not cables / conductors" : "no cable / conductor named");
  else if (OTHER_PRODUCT.test(mail.subject)) reasons.push("subject also names non-cable products");

  const row: EnquiryRow = {
    docketNo: `MAIL-${mail.gmailId}`, // placeholder until the terminal gives the ENQ docket
    enquiryDate: receivedAt.slice(0, 10),
    party: senderDomain(mail.sender),
    utility: null,
    quotationNo: QUOTE_NO.exec(all)?.[0].toUpperCase() ?? null,
    contractNo: null,
    lostOrScope: null,
    quotationDate: null,
    accountHolder: null,
    allocatedTo: null,
    status: reasons.length ? "Waiting for a person" : "New (from mail)",
    emailId: sender,
    emailSubject: mail.subject,
    contactNo: null,
    reverseAuction: /reverse auction|\bra\b/i.test(all) ? true : null,
    cvaValue: null,
    type: enquiryType(all),
    item: null,
    tenderQty: null,
    priceBasis: /\bfirm\b/i.test(all) ? "FIRM" : /\b(variable|pv|price variation)\b/i.test(all) ? "VARIABLE" : null,
    alRate: null,
    cuRate: null,
    tenderRefNo,
    source: "mail",
    needsHuman: reasons.length > 0,
    needsHumanWhy: reasons.length ? reasons.join("; ") : null,
  };
  return { ...base, kind: reasons.length ? "needs-human" : "enquiry", why: reasons.join("; ") || "Cable / conductor enquiry", row };
}

/** Gmail search words: mails from the company domain that look like enquiries. Narrow with FLOW_ENQUIRY_MAIL_QUERY. */
export const ENQUIRY_MAIL_QUERY = "from:laserpowerinfra.com {enquiry inquiry RFQ tender quotation bid} -category:promotions";

/** Reads new mails (read-only) and classifies them. LAN / job use only; the mailbox must be an @laserpowerinfra.com one. */
export async function readEnquiryMails(known: KnownEnquiries, { after = null as Date | null, limit = 50 } = {}): Promise<MailVerdict[]> {
  const mailbox = process.env.FLOW_ENQUIRY_MAILBOX?.trim();
  if (!mailbox) throw new Error("FLOW_ENQUIRY_MAILBOX is not set");
  if (!/@laserpowerinfra\.com$/i.test(mailbox)) throw new Error("FLOW_ENQUIRY_MAILBOX must be an @laserpowerinfra.com mailbox");
  const query = process.env.FLOW_ENQUIRY_MAIL_QUERY?.trim() || ENQUIRY_MAIL_QUERY;
  const ids = await listMailIds(mailbox, query, after, limit);
  const out: MailVerdict[] = [];
  for (const id of ids) out.push(classifyEnquiryMail(await readMail(mailbox, id, { files: false }), known));
  return out;
}
