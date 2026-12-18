// Per-order mail trail (read-only). Two sources:
// 1. Google Sheet "Mail Documents – Mapping Guideline", tab MAPPING: one row per mail attachment, logged by the mail
//    backend (Minmoy): mail date, company, document type, file, client label, sender, subject, docket no., PO / LOA no.,
//    Gmail labels, Drive link, Mail link. Laser rows only (GMD, Ceebuild, UIC, Dailmer are never read in).
//    The order keys are taken from its Docket and PO / LOA columns, the Gmail labels ("PGCIL-DPO01" = party code) and
//    document numbers written in the subject / file name (contract S4..Y-, quotation LQ.., MC L1..Y-, offer O1..Y-, DI D1..Y-).
// 2. SFG Data API tables bal_mc_docs (documents uploaded against a contract line) and sample_docs (against a DI).
// Senders: only @laserpowerinfra.com addresses are kept; any other sender is "external".
import { batchGet } from "../../sheets/client.ts";
import { readTable } from "../../dhulagori/source.ts";
import { docketKey } from "./terminal.ts";
import { byHeader, companySender, isoDay, OTHER_BUSINESS, text } from "./util.ts";

export const MAIL_MAPPING_SHEET = { id: "1589ghckqGydZe-yiPstvdaPGWGr-cCu9xIyusa0Y8N8", name: "Mail Documents – Mapping Guideline", tab: "MAPPING" } as const;

export type OrderKeyType = "contract" | "quotation" | "mc" | "offer" | "di" | "productionOrder" | "docket" | "partyOrder" | "party";

export type MailTrailRow = {
  orderKey: string;
  keyType: OrderKeyType;
  mailDate: string | null; // yyyy-mm-dd
  subject: string | null;
  from: string | null; // an @laserpowerinfra.com address, "external", or null (uploaded document)
  docType: string | null; // PO-LOA, DI-CIP-MDCC-Inspection, Invoice-GRN, GTP, Drawing, QAP, Enquiry-Tender …
  fileName: string | null;
  status: string | null; // Original / Revised / Approved / Unapproved / Draft
  link: string | null; // mail link when there is one, else the Drive link
  driveLink: string | null;
  source: "mail-mapping" | "sfg-bal-mc-docs" | "sfg-sample-docs";
};

const PATTERNS: [OrderKeyType, RegExp][] = [
  ["contract", /\b(?:S[1-5]\d{2}Y|RC\d{2}Y)-\d{5}\b/gi],
  ["quotation", /\bL[QTGBD]\d{2}[YO]-\d{5}\b/gi],
  ["mc", /\bL[1-9]\d{2}Y-\d{5}\b/gi],
  ["offer", /\bO[1-9]\d{2}Y-\d{1,5}\b/gi],
  ["di", /\bD[1-9]\d{2}Y-\d{1,5}\b/gi],
  ["productionOrder", /\bP[1-9]\d{2}Y-\d{5}\b/gi],
];

/** Every document number written in a text, with its kind. */
export function orderKeysIn(s: string): { key: string; type: OrderKeyType }[] {
  const out = new Map<string, OrderKeyType>();
  for (const [type, re] of PATTERNS) for (const m of s.matchAll(re)) out.set(m[0].toUpperCase(), type);
  const d = /\bENQ[\s-]*\d{4,6}(?:-\d{2}-\d{2})?/i.exec(s);
  if (d && docketKey(d[0])) out.set(docketKey(d[0])!, "docket");
  return [...out].map(([key, type]) => ({ key, type }));
}

/** A real PO / LOA reference has a digit and is not one of the backend's placeholder words. */
const poRef = (v: unknown) => {
  const s = text(v);
  return s && /\d/.test(s) && !/^(nill?|na|copies|confirmation|approval|booking)\b/i.test(s) ? s : null;
};

export function parseMailMapping(values: unknown[][]): MailTrailRow[] {
  const t = byHeader(values);
  const out: MailTrailRow[] = [];
  for (const r of t.rows) {
    const company = text(t.get(r, "Company"));
    if (company !== "Laser") continue;
    const subject = text(t.get(r, "Mail subject"));
    const fileName = text(t.get(r, "File name"));
    const labels = text(t.get(r, "All mail labels")) ?? "";
    if (OTHER_BUSINESS.test(`${subject ?? ""} ${labels}`)) continue;
    const driveLink = text(t.get(r, "Drive link"));
    const mailLink = text(t.get(r, "Mail link"));
    const base = {
      mailDate: isoDay(t.get(r, "Mail date")),
      subject,
      from: companySender(t.get(r, "From")),
      docType: text(t.get(r, "Document type")),
      fileName,
      status: text(t.get(r, "Status")),
      link: mailLink ?? driveLink,
      driveLink,
      source: "mail-mapping" as const,
    };
    const keys = new Map<string, OrderKeyType>();
    for (const k of orderKeysIn(`${subject ?? ""} ${fileName ?? ""} ${text(t.get(r, "PO / LOA no.")) ?? ""}`)) keys.set(k.key, k.type);
    const docket = docketKey(t.get(r, "Docket no. (Sales Enquiry 3)"));
    if (docket) keys.set(docket, "docket");
    const po = poRef(t.get(r, "PO / LOA no."));
    if (po && !keys.has(po.toUpperCase())) keys.set(po, "partyOrder");
    for (const m of labels.matchAll(/\b[A-Z][A-Z0-9&]*-([A-Z]{3}\d{2})\b/g)) keys.set(m[1], "party");
    for (const [orderKey, keyType] of keys) out.push({ orderKey, keyType, ...base });
  }
  return out;
}

type Row = Record<string, string | null>;

/** SFG uploaded documents: bal_mc_docs (row_key "S426Y-00036|9|FC6200002") and sample_docs (di_no "S426Y-00036|8|D126Y-1165"). */
export function parseSfgDocs(balMcDocs: Row[], sampleDocs: Row[]): MailTrailRow[] {
  const row = (r: Row, source: MailTrailRow["source"], orderKey: string, keyType: OrderKeyType): MailTrailRow => ({
    orderKey,
    keyType,
    mailDate: isoDay(r.uploaded_at),
    subject: null,
    from: null,
    docType: text(r.doc_type) ?? text(r.file_name)?.replace(/\.[a-z0-9]+$/i, "") ?? null,
    fileName: text(r.file_name),
    status: null,
    link: text(r.web_link),
    driveLink: text(r.web_link),
    source,
  });
  const out: MailTrailRow[] = [];
  for (const r of balMcDocs) {
    const contract = text(r.vrno) ?? text(r.row_key)?.split("|")[0] ?? null;
    if (contract) out.push(row(r, "sfg-bal-mc-docs", contract.toUpperCase(), "contract"));
  }
  for (const r of sampleDocs) {
    const [contract, , di] = (text(r.di_no) ?? "").split("|");
    if (contract) out.push(row(r, "sfg-sample-docs", contract.toUpperCase(), "contract"));
    if (di) out.push(row(r, "sfg-sample-docs", di.toUpperCase(), "di"));
  }
  return out;
}

export async function readMailMapping() {
  const [values] = await batchGet(MAIL_MAPPING_SHEET.id, [`'${MAIL_MAPPING_SHEET.tab}'!A1:Z`]);
  return parseMailMapping(values);
}

/** LAN only (SFG Data API). */
export async function readSfgDocs(read: (table: string) => Promise<Row[]> = readTable) {
  const [a, b] = await Promise.all([read("bal_mc_docs"), read("sample_docs")]);
  return parseSfgDocs(a, b);
}
