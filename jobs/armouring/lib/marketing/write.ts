// Every write of the Marketing module (docs/marketing/03-Developer-Guide.md; MD mail 14-Dec-26). Plain SQL over the
// `Db` of lib/tender/sql.ts, so the same code runs on Prisma (the app) and on PGlite (tests/marketing).
// R8: each write and its audit_log row (who, when, old and new value) are one transaction.
import { createEnquiry } from "../tender/enquiry-write.ts";
import { inTransaction, type Db } from "../tender/sql.ts";
import { castOf, coerceField, REGISTERS, type Register, type Values } from "./registers.ts";
import { MARKETING_RULES_KEY, rulesFrom, RULE_DEFS, type MarketingRules } from "./rules.ts";
import { canMove, DECISION_STAGES, isStage, SOURCES, type Stage } from "./stages.ts";

type Change = Record<string, { old: unknown; new: unknown }>;
export const audit = (db: Db, actor: string, action: string, table: string, pk: unknown, changes: unknown) =>
  db.query("INSERT INTO audit_log (actor, action, table_name, pk, changes) VALUES ($1, $2, $3, $4, $5::jsonb)", [actor, action, table, String(pk), JSON.stringify(changes)]);

/** A value as text for comparing old with new: JSON with sorted keys (jsonb does not keep key order). */
export function canon(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const sort = (x: unknown): unknown => (Array.isArray(x) ? x.map(sort) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort((x as Values)[k])])) : x);
  return typeof v === "object" ? JSON.stringify(sort(v)) : String(v);
}

/**
 * Creates (id null) or changes one row of a register. Only the register's fields that `values` names are touched;
 * each is checked against its type and list. Returns the row's key. Nothing changed = nothing written.
 */
export const saveRecord = async (db: Db, reg: Register, id: string | null, values: Values, actor: string, today: string): Promise<string> => (await save(db, reg, id, values, actor, today)).pk;

async function save(db: Db, reg: Register, id: string | null, values: Values, actor: string, today: string): Promise<{ pk: string; changed: boolean }> {
  const pk = reg.pk ?? "id";
  const typed: Values = {};
  for (const f of reg.fields) if (f.name in values) typed[f.name] = coerceField(f, values[f.name]);
  return inTransaction(db, async () => {
    const old: Values | null = id === null ? null : ((await db.query(`SELECT to_jsonb(t) AS row FROM "${reg.table}" t WHERE "${pk}"::text = $1 FOR UPDATE`, [id])).rows[0]?.row ?? null);
    if (id !== null && !old && !reg.upsert) throw new Error(`${reg.title} not found`);
    const next = { ...typed, ...reg.derive?.({ ...old, ...typed }, old, actor, today) };
    for (const f of reg.fields) if (f.required && (old ? f.name in next && next[f.name] === null : next[f.name] == null)) throw new Error(`${f.label} is needed`);
    const cast = (col: string) => {
      const f = reg.fields.find((x) => x.name === col);
      return f ? castOf(f) : col.endsWith("_on") ? "date" : "text"; // derived columns: dates end in _on
    };
    const jsonOf = (col: string, v: unknown) => (reg.fields.find((x) => x.name === col)?.type === "json" && typeof v === "string" ? JSON.parse(v) : v);
    const cols = Object.keys(next).filter((c) => canon(jsonOf(c, next[c])) !== canon(old?.[c]));
    const changes: Change = Object.fromEntries(cols.map((c) => [c, { old: old?.[c] ?? null, new: jsonOf(c, next[c]) }]));
    if (old) {
      if (!cols.length) return { pk: id!, changed: false };
      const set = cols.map((c, i) => `"${c}" = $${i + 3}::${cast(c)}`).join(", ");
      await db.query(`UPDATE "${reg.table}" SET ${set}, updated_by = $2, updated_at = now() WHERE "${pk}"::text = $1`, [id, actor, ...cols.map((c) => next[c])]);
      await audit(db, actor, "UPDATE", reg.table, id, changes);
      return { pk: id!, changed: true };
    }
    const names = [...(reg.upsert ? [pk] : []), ...cols, "updated_by", ...(reg.upsert ? [] : ["created_by"])];
    const params = [...(reg.upsert ? [id] : []), ...cols.map((c) => next[c]), actor, ...(reg.upsert ? [] : [actor])];
    const marks = names.map((c, i) => `$${i + 1}::${cols.includes(c) ? cast(c) : "text"}`);
    const made = (await db.query(`INSERT INTO "${reg.table}" (${names.map((c) => `"${c}"`).join(", ")}) VALUES (${marks.join(", ")}) RETURNING "${pk}"::text AS pk`, params)).rows[0].pk as string;
    await audit(db, actor, "INSERT", reg.table, made, changes);
    return { pk: made, changed: true };
  });
}

export type SyncResult = { added: number; changed: number; same: number; skipped: { index: number; why: string }[] };

/**
 * §7: tenders pushed by the office-LAN job. Idempotent on source + source_id (§13.1: a re-sync makes no duplicate).
 * A row's fields are the tender register's (snake_case, as §3.1) plus `extraction` (§3.2). The stage of a tender is
 * never set by the sync: a new one starts at New. A bad row is skipped with its reason; the rest are stored.
 */
export async function syncTenders(db: Db, rows: unknown, today: string, actor = "sync"): Promise<SyncResult> {
  if (!Array.isArray(rows)) throw new Error("tenders: a list is needed");
  const out: SyncResult = { added: 0, changed: 0, same: 0, skipped: [] };
  const reg = REGISTERS.tender;
  for (const [index, r] of rows.entries()) {
    try {
      const v = (r && typeof r === "object" ? r : {}) as Values;
      const sourceId = typeof v.source_id === "string" || typeof v.source_id === "number" ? String(v.source_id).trim() : "";
      if (!(SOURCES as readonly unknown[]).includes(v.source) || !sourceId) throw new Error("source and source_id are needed");
      const found = (await db.query("SELECT id::text AS id FROM mkt_tender WHERE source = $1 AND source_id = $2", [v.source, sourceId])).rows[0];
      const { changed } = await save(db, reg, found?.id ?? null, { ...v, source_id: sourceId }, actor, today);
      out[!found ? "added" : changed ? "changed" : "same"]++;
    } catch (e) {
      out.skipped.push({ index, why: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

export async function tenderOf(db: Db, id: string) {
  const row = (await db.query("SELECT to_jsonb(t) AS row FROM mkt_tender t WHERE id::text = $1 FOR UPDATE", [id])).rows[0]?.row as Values | undefined;
  if (!row || !isStage(row.stage)) throw new Error("Tender not found");
  return row as Values & { stage: Stage };
}

/** Sets the stage and writes its audit row (§4: each transition is audited and can carry a mail id, R6). */
async function setStage(db: Db, t: Values & { stage: Stage }, to: Stage, o: MoveNote, actor: string, today: string) {
  // R4: "Submitted" keeps the row as it stood when the bid went in. Later edits change the row; the snapshot is never
  // written again. L1, Cancelled and Order received also set the result fields they mean.
  await db.query(
    `UPDATE mkt_tender SET
       snapshot = CASE WHEN $2::text = 'Submitted' THEN (to_jsonb(mkt_tender) - 'snapshot') || jsonb_build_object('stage', 'Submitted', 'submitted_on', coalesce(submitted_on, $4::date), 'submission_mail_id', coalesce($5::text, submission_mail_id)) ELSE snapshot END,
       submitted_on = CASE WHEN $2::text = 'Submitted' THEN coalesce(submitted_on, $4::date) ELSE submitted_on END,
       submission_mail_id = CASE WHEN $2::text = 'Submitted' THEN coalesce($5::text, submission_mail_id) ELSE submission_mail_id END,
       result = CASE $2::text WHEN 'L1' THEN 'L1' WHEN 'Cancelled' THEN 'Cancelled' ELSE result END,
       result_date = CASE WHEN $2::text = 'L1' THEN coalesce(result_date, $4::date) ELSE result_date END,
       order_received = order_received OR $2::text = 'Order received',
       contract_ref = coalesce($6::text, contract_ref),
       stage = $2::text, updated_by = $3, updated_at = now()
     WHERE id = $1::bigint`,
    [t.id, to, actor, today, o.mailId || null, o.contractRef || null],
  );
  await audit(db, actor, "TRANSITION", "mkt_tender", t.id, { stage: { old: t.stage, new: to }, note: o.note || null, mail_id: o.mailId || null, ...(o.contractRef ? { contract_ref: { old: t.contract_ref ?? null, new: o.contractRef } } : {}) });
}

type MoveNote = { note?: string | null; mailId?: string | null; contractRef?: string | null };

/**
 * One allowed move of §4. The bid decision's stages are reached only through proposeBid / decideBid.
 * §9: the move to "Contract" stores the ERP sales contract no. on the tender (the link back). The contract itself is
 * made in ERP, which stays master (R2): nothing is created from here.
 */
export async function transition(db: Db, id: string, to: string, o: MoveNote, actor: string, today: string) {
  return inTransaction(db, async () => {
    const t = await tenderOf(db, id);
    if (!isStage(to) || !canMove(t.stage, to)) throw new Error(`A tender at "${t.stage}" cannot move to "${to}"`);
    if (DECISION_STAGES.includes(to)) throw new Error(`"${to}" is set by the bid proposal and its approval`);
    const contractRef = to === "Contract" ? (o.contractRef ?? "").trim() : "";
    if (to === "Contract" && !contractRef) throw new Error("The ERP sales contract no. is needed to move to Contract");
    await setStage(db, t, to, { ...o, contractRef }, actor, today);
  });
}

/** §9: the stages from which a tender can become an enquiry (bid approved, and not closed). */
export const ENQUIRY_STAGES: readonly Stage[] = ["Bid approved", "Costing", "Submitted", "Price opened", "L1", "Order received"];

/**
 * §9 / §13.6 Tender → Enquiry: one enquiry per tender, carrying the same tender_ref ("TENDER DOCKET NO (MKT)"), the
 * client, the NIT no. and the last date. The docket goes back on the tender. Item lines are not made: an enquiry item
 * needs an ERP item, which a tender does not have (the tender's work and quantity go in the subject line).
 * shortcut: no item lines and no enquiry category (a picklist of the Enquiry desk) are filled, add them when the tender sync gives item lines with ERP items.
 */
export async function createEnquiryFromTender(db: Db, id: string, actor: string): Promise<string> {
  return inTransaction(db, async () => {
    const t = await tenderOf(db, id);
    if (t.docket_no) throw new Error(`This tender already has enquiry ${t.docket_no}`);
    if (!ENQUIRY_STAGES.includes(t.stage)) throw new Error(`A tender at "${t.stage}" cannot become an enquiry: the bid must be approved first`);
    const { docketNo } = await createEnquiry(
      db,
      { tender_docket_no_mkt: t.tender_ref, party_name: t.client_name, enquiry_tender_no: t.nit_no, due_date: t.last_submission_date, email_subject: [t.work_description, t.quantity != null ? `${t.quantity} ${t.unit ?? ""}`.trim() : null].filter(Boolean).join(" · ") || null },
      actor,
    );
    await db.query("UPDATE mkt_tender SET docket_no = $2, updated_by = $3, updated_at = now() WHERE id = $1::bigint", [t.id, docketNo, actor]);
    await audit(db, actor, "UPDATE", "mkt_tender", t.id, { docket_no: { old: null, new: docketNo } });
    return docketNo;
  });
}

const OPEN_DECISION = "(decision IS NULL OR decision = 'Hold')";

/** §3.8: the team proposes Bid or No bid with a reason; the tender waits at "Bid proposed" for the approver. */
export async function proposeBid(db: Db, id: string, proposal: string, reason: string, actor: string, today: string) {
  if (proposal !== "Bid" && proposal !== "No bid") throw new Error("Proposal: Bid or No bid");
  if (!reason.trim()) throw new Error("A reason is needed");
  return inTransaction(db, async () => {
    const t = await tenderOf(db, id);
    const open = (await db.query(`SELECT 1 FROM mkt_bid_decision WHERE tender_id = $1::bigint AND ${OPEN_DECISION}`, [id])).rows.length > 0;
    if (!(t.stage === "QR checked" || (t.stage === "Bid proposed" && !open))) throw new Error(open ? "A proposal is already waiting for a decision" : `A tender at "${t.stage}" cannot take a bid proposal`);
    const made = (await db.query("INSERT INTO mkt_bid_decision (tender_id, proposal, reason, proposed_by) VALUES ($1::bigint, $2, $3, $4) RETURNING id", [id, proposal, reason.trim(), actor])).rows[0].id;
    await audit(db, actor, "INSERT", "mkt_bid_decision", made, { tender_id: { old: null, new: t.id }, proposal: { old: null, new: proposal }, reason: { old: null, new: reason.trim() } });
    if (t.stage === "QR checked") await setStage(db, t, "Bid proposed", { note: `${proposal} proposed: ${reason.trim()}` }, actor, today);
  });
}

/**
 * R9: the approver's Approve / Reject / Hold with a note. Approved moves the tender to "Bid approved" (a Bid proposal)
 * or "No bid" (a No bid proposal). Hold keeps it waiting. Rejected leaves the tender at "Bid proposed" for a fresh
 * proposal: the guide does not say where a rejected proposal goes.
 */
export async function decideBid(db: Db, decisionId: string, decision: string, note: string, actor: string, today: string) {
  if (!["Approved", "Rejected", "Hold"].includes(decision)) throw new Error("Decision: Approved, Rejected or Hold");
  return inTransaction(db, async () => {
    const d = (await db.query(`SELECT id, tender_id::text AS tender_id, proposal, decision FROM mkt_bid_decision WHERE id::text = $1 AND ${OPEN_DECISION} FOR UPDATE`, [decisionId])).rows[0];
    if (!d) throw new Error("This proposal is not waiting for a decision");
    await db.query("UPDATE mkt_bid_decision SET decision = $2, note = $3, decided_by = $4, decided_on = now() WHERE id = $1", [d.id, decision, note.trim() || null, actor]);
    await audit(db, actor, "UPDATE", "mkt_bid_decision", d.id, { decision: { old: d.decision, new: decision }, note: { old: null, new: note.trim() || null } });
    if (decision === "Approved") await setStage(db, await tenderOf(db, d.tender_id), d.proposal === "Bid" ? "Bid approved" : "No bid", { note: note.trim() || `${d.proposal} approved` }, actor, today);
  });
}

/** R7 / §13.3: a performance certificate (by its serial) goes with a bid only when Verified, with verifier and date. */
export async function attachCertificate(db: Db, tenderId: string, serial: string, actor: string) {
  return inTransaction(db, async () => {
    const c = (
      await db.query(
        `SELECT p.id, v.verification_status AS status, v.verified_by, v.verified_on FROM performance_certificates p
         LEFT JOIN mkt_cert_verification v ON v.certificate_id = p.id WHERE p.serial::text = $1`,
        [serial.trim()],
      )
    ).rows[0];
    if (!c) throw new Error(`No certificate with serial ${serial}`);
    if (c.status !== "Verified" || !c.verified_by || !c.verified_on) throw new Error("Only a certificate verified with the customer (verifier and date on record) can go with a bid");
    const made = (await db.query("INSERT INTO mkt_tender_cert (tender_id, certificate_id, attached_by) VALUES ($1::bigint, $2, $3) ON CONFLICT DO NOTHING RETURNING 1", [tenderId, c.id, actor])).rows.length;
    if (made) await audit(db, actor, "INSERT", "mkt_tender_cert", `${tenderId}/${c.id}`, { certificate_serial: { old: null, new: Number(serial) } });
  });
}

/**
 * §10 "Create requests": a "To request" line for every past supply (customer + PO + item schedule of "SupplyHistory")
 * that has no performance certificate and no request yet; `party` narrows it to customers containing that text.
 * Nothing is sent to anyone: the request mail is written by a person and its Gmail id noted on the line.
 */
export async function createCertRequests(db: Db, actor: string, party = ""): Promise<number> {
  return inTransaction(db, async () => {
    const made = (
      await db.query(
        `INSERT INTO mkt_cert_request (party_name, party_ref_no, item_schedule, created_by, updated_by)
         SELECT DISTINCT btrim(s."partyName"), coalesce(btrim(s."partyRefNo"), ''), coalesce(btrim(s."itemSchedule"), ''), $1, $1
         FROM "SupplyHistory" s
         WHERE btrim(coalesce(s."partyName", '')) <> '' AND ($2 = '' OR s."partyName" ILIKE '%' || $2 || '%')
           AND NOT EXISTS (SELECT 1 FROM "_CertSupplyHistory" l WHERE l."B" = s.id)
         ON CONFLICT DO NOTHING RETURNING id`,
        [actor, party.trim()],
      )
    ).rows.length;
    if (made) await audit(db, actor, "INSERT", "mkt_cert_request", "*", { created: made, party: party.trim() || null });
    return made;
  });
}

export async function readRules(db: Db): Promise<MarketingRules> {
  return rulesFrom((await db.query("SELECT value FROM settings WHERE key = $1", [MARKETING_RULES_KEY])).rows[0]?.value);
}

/** R5: the admin's new thresholds; takes effect on the next page view, no deploy (§13.5). */
export async function saveRules(db: Db, values: Values, actor: string): Promise<MarketingRules> {
  return inTransaction(db, async () => {
    const old = await readRules(db);
    const next = { ...old };
    for (const r of RULE_DEFS) {
      if (!(r.key in values)) continue;
      const n = Number(String(values[r.key]).trim());
      if (String(values[r.key]).trim() === "" || !Number.isFinite(n) || n < 0) throw new Error(`${r.label}: a number of 0 or more is needed`);
      next[r.key] = n;
    }
    const changes: Change = Object.fromEntries(RULE_DEFS.filter((r) => old[r.key] !== next[r.key]).map((r) => [r.key, { old: old[r.key], new: next[r.key] }]));
    if (!Object.keys(changes).length) return old;
    await db.query(
      `INSERT INTO settings (key, value, description, updated_by, updated_at) VALUES ($1, $2::jsonb, 'Marketing module rules (Developer Guide §6)', $3, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [MARKETING_RULES_KEY, JSON.stringify(next), actor],
    );
    await audit(db, actor, "UPDATE", "settings", MARKETING_RULES_KEY, changes);
    return next;
  });
}
