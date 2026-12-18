// Phase 2 writes of the Marketing module (docs/marketing/03-Developer-Guide.md §5.2, §5.3, §3.7; MD mail 14-Dec-26):
// the QR check against what Laser has, the issued QR report, and the trial log's numbering and lock.
import { inTransaction, type Db } from "../tender/sql.ts";
import { AUTO_CATEGORIES, matchLine, missingDocuments, tenderFit, type Evidence, type QrLine, type TypeTest } from "./qr.ts";
import type { Register, Values } from "./registers.ts";
import { anyDay } from "./sheet-day.ts";
import { testsNamedIn, TYPE_TEST_REPORTS } from "../tender/standard/index.ts";
import { audit, canon, readRules, saveRecord, tenderOf } from "./write.ts";

/**
 * A register's save as the pages call it. The QR trial log (§3.7) numbers its entries itself and is locked, for new
 * entries and for changes, once qr_trial_size entries are in.
 */
export async function saveRegister(db: Db, reg: Register, id: string | null, values: Values, actor: string, today: string): Promise<string> {
  if (reg.key !== "trial") return saveRecord(db, reg, id, values, actor, today);
  return inTransaction(db, async () => {
    const { n, last } = (await db.query("SELECT count(*)::int AS n, coalesce(max(trial_no), 0)::int AS last FROM mkt_qr_trial")).rows[0];
    const size = (await readRules(db)).qr_trial_size;
    if (n >= size) throw new Error(`The trial is complete (${size} entries): the log is locked`);
    const typed = { ...values };
    delete typed.trial_no;
    return saveRecord(db, reg, id, id === null ? { ...typed, trial_no: last + 1 } : typed, actor, today);
  });
}

const certKey = (s: string | null) => (s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
/** The type test reports that have been read (lib/tender/standard), with their tests: added to the ledger's, the same report once. */
function addReadReports(list: TypeTest[], like: string) {
  const want = like.toLowerCase();
  for (const t of TYPE_TEST_REPORTS) {
    if (t.result !== "Checked" || ![t.name, t.type, t.code].some((x) => x.toLowerCase().includes(want))) continue;
    const same = t.certNo ? list.find((x) => certKey(x.certNo) === certKey(t.certNo)) : undefined;
    const tests = t.tests.map((x) => x.name);
    if (same) same.tests = tests;
    else list.push({ certNo: t.certNo, issued: t.issued, expire: t.expire, tests });
  }
}

/** What Laser has for one QR line (R2: read where it already is): ERP sale bills, the Type Test ledger, the financial years. */
async function evidenceFor(db: Db, itemMatch: string | null, category: string, requirement = ""): Promise<Evidence> {
  const like = (itemMatch ?? "").trim();
  const supplies =
    like && (category === "Supply experience" || category === "Single order value")
      ? (
          await db.query(
            `SELECT btrim(s."partyName") || ' / ' || coalesce(nullif(btrim(s."partyRefNo"), ''), '(no PO)') AS "order", s."saleBillDate" AS date,
                    coalesce(s."invoiceQty", 0)::float8 AS qty, coalesce(s."invoiceAmt", 0)::float8 AS value,
                    EXISTS (SELECT 1 FROM "_CertSupplyHistory" l JOIN mkt_cert_verification v ON v.certificate_id = l."A" WHERE l."B" = s.id AND v.verification_status = 'Verified') AS verified
             FROM "SupplyHistory" s WHERE s."itemSchedule" ILIKE '%' || $1 || '%' OR s."itemName" ILIKE '%' || $1 || '%'`,
            [like],
          )
        ).rows.map((r) => ({ ...r, date: anyDay(r.date) }))
      : [];
  const typeTests: TypeTest[] =
    like && category === "Type test"
      ? (
          await db.query(
            `SELECT data->>'Test Certificate No' AS "certNo", data->>'Issued' AS issued, data->>'Expire' AS expire FROM sheet_snapshot
             WHERE sheet_key = 'TYPE_TEST_LEDGER' AND tab_name = 'TTR JIST'
               AND (data->>'Item Name' ILIKE '%' || $1 || '%' OR data->>'Type' ILIKE '%' || $1 || '%' OR data->>'Cable/Conductor Size' ILIKE '%' || $1 || '%')`,
            [like],
          )
        ).rows.map((r) => ({ certNo: r.certNo, issued: anyDay(r.issued), expire: anyDay(r.expire) }))
      : [];
  if (like && category === "Type test") addReadReports(typeTests, like);
  const years = category === "Turnover" || category === "Net worth" ? (await db.query("SELECT fy, turnover::float8 AS turnover, net_worth::float8 AS net_worth, audited FROM mkt_financial_year")).rows : [];
  return { supplies, typeTests, years, ...(category === "Type test" ? { testsAsked: testsNamedIn(requirement) } : {}) };
}

const NEEDS_ITEM: readonly string[] = ["Supply experience", "Single order value", "Type test"];
const linesOf = async (db: Db, tenderId: string, lock = "") =>
  (await db.query(`SELECT to_jsonb(q) AS row FROM mkt_qr_line q WHERE tender_id = $1::bigint ORDER BY id ${lock}`, [tenderId])).rows.map((r) => r.row as QrLine & Values);

/**
 * §5.2, §5.3 (the guide's POST …/qr/check): checks every line that has a formula, stores status, evidence and gap,
 * then the tender's fit. Returns the fit and the missing-document list. Hand-set lines count in the fit as they stand.
 * Quantities are summed as the sale bills give them: no unit is converted, so the line's minimum must be in the same unit.
 */
export async function runQrCheck(db: Db, tenderId: string, actor: string, today: string) {
  return inTransaction(db, async () => {
    const t = await tenderOf(db, tenderId);
    const lines = await linesOf(db, tenderId, "FOR UPDATE");
    for (const l of lines) {
      if (!AUTO_CATEGORIES.includes(l.category)) continue;
      const m =
        NEEDS_ITEM.includes(l.category) && !String(l.item_match ?? "").trim()
          ? { status: "Unchecked" as const, evidence: [] as string[], gap: "Say which item schedule / item name counts for this line" }
          : matchLine(l, await evidenceFor(db, l.item_match as string | null, l.category, String(l.requirement_text ?? "")), today, (t.last_submission_date as string | null) ?? null)!;
      if (m.status !== l.match_status || (m.gap ?? null) !== (l.gap_note ?? null) || canon(m.evidence) !== canon(l.matched_evidence)) {
        await db.query("UPDATE mkt_qr_line SET match_status = $2, matched_evidence = $3::jsonb, gap_note = $4, updated_by = $5, updated_at = now() WHERE id = $1::bigint", [l.id, m.status, JSON.stringify(m.evidence), m.gap, actor]);
        await audit(db, actor, "QR_CHECK", "mkt_qr_line", l.id, { match_status: { old: l.match_status, new: m.status }, gap_note: { old: l.gap_note ?? null, new: m.gap } });
      }
      Object.assign(l, { match_status: m.status, gap_note: m.gap, matched_evidence: m.evidence });
    }
    return { fit: await storeFit(db, t, lines, actor), missing: missingDocuments(lines), lines };
  });
}

/** §5.3: the tender's fit from its lines as they stand, stored when it changed. */
async function storeFit(db: Db, t: Values, lines: QrLine[], actor: string) {
  const fit = tenderFit(lines);
  if (fit !== t.fit_result) {
    await db.query("UPDATE mkt_tender SET fit_result = $2, updated_by = $3, updated_at = now() WHERE id = $1::bigint", [t.id, fit, actor]);
    await audit(db, actor, "UPDATE", "mkt_tender", t.id, { fit_result: { old: t.fit_result, new: fit } });
  }
  return fit;
}

/** R4 "Issue QR report": the lines, fit and missing documents as they stand now, frozen. Later checks do not touch it. */
export async function issueQrReport(db: Db, tenderId: string, actor: string): Promise<string> {
  return inTransaction(db, async () => {
    const t = await tenderOf(db, tenderId);
    const lines = await linesOf(db, tenderId);
    if (!lines.length) throw new Error("This tender has no QR lines to report");
    // A line set by hand since the last check moves the fit: the report states the fit of the lines it freezes.
    const fit = await storeFit(db, t, lines, actor);
    const snapshot = { tender_ref: t.tender_ref, client_name: t.client_name, nit_no: t.nit_no, fit_result: fit, missing: missingDocuments(lines), lines };
    const id = (await db.query("INSERT INTO mkt_qr_report (tender_id, fit_result, snapshot, issued_by) VALUES ($1::bigint, $2, $3::jsonb, $4) RETURNING id::text AS id", [tenderId, fit, JSON.stringify(snapshot), actor])).rows[0].id as string;
    await audit(db, actor, "INSERT", "mkt_qr_report", id, { tender_id: { old: null, new: t.id }, fit_result: { old: null, new: fit } });
    return id;
  });
}
