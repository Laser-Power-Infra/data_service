// The DP rules at work (guide sections 1.5 and 5, phase P2; MD mail 14-Dec-26). The rules live in dist_rule (seeded as
// the guide words them, all "proposed"); this file holds only how each code is checked against the data. A rule raises
// flags only while the MD has approved it and, where it has a threshold in days, has given the days: until then the
// rules page says why it is not running – never a guessed number. Pure SQL through DistDb, so it runs on PGlite in the tests.
import { Prisma } from "../generated/prisma/client.ts";
import type { DistDb } from "./store.ts";

const q = Prisma.sql;
const TODAY = q`(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const ymd = (x: Prisma.Sql) => q`to_char(${x}, 'YYYY-MM-DD')`;

export type Condition = { days?: number | null; proposedDays?: number; enforced?: string; needs?: string; note?: string };
export type Rule = { id: number; code: string; topic: string; rule: string; condition: Condition; onFail: string; status: string };
export const RULE_STATUSES = ["proposed", "approved", "off"] as const;

/** Contractor bill quantity against ERP consumption, per contractor, project and item (DP-B-01). */
export const ITEM_GAPS = q`(SELECT contractor_id, project_id, item_code, sum(billed) AS billed, sum(consumed) AS consumed
  FROM (SELECT contractor_id, project_id, item_code, qty AS billed, 0 AS consumed FROM dist_contractor_bill WHERE item_code IS NOT NULL AND qty IS NOT NULL
        UNION ALL SELECT contractor_id, project_id, item_code, 0, consumed_qty FROM dist_consumption WHERE contractor_id IS NOT NULL) x GROUP BY 1, 2, 3)`;
const PAID = q`(SELECT contractor_id, project_id, sum(billed) AS billed, sum(paid) AS paid
  FROM (SELECT contractor_id, project_id, amount AS billed, 0 AS paid FROM dist_contractor_bill UNION ALL SELECT contractor_id, project_id, 0, amount FROM dist_contractor_payment) x GROUP BY 1, 2)`;
const OPEN_BILL = q`dist_bill b JOIN dist_project p ON p.id = b.project_id WHERE b.balance > 0`;
/** Location rules are one flag per project with the count (West Bengal alone has thousands of such locations). */
const locations = (where: Prisma.Sql, what: string) => q`
  SELECT l.project_id, l.project_id, count(*) || ${` location(s) ${what}`}::text, p.hod_user_id
  FROM dist_location l LEFT JOIN dist_project p ON p.id = l.project_id WHERE ${where} GROUP BY l.project_id, p.hod_user_id`;

/**
 * What fails each rule now: (project_id, ref_key, message, owner_user_id), one row per ref_key. The owner is who the
 * guide's "on fail" sends the flag to: the bill's owner, or the project's HOD; none for the MD's list.
 * Codes not here raise no flag: DP-A-06, DP-A-07 and DP-E-01 are checks made on entry and on screen (lib/dist/followup.ts,
 * lib/dist/formulas.ts); DP-C-02, DP-D-01 and DP-D-04 need data or a rule the pack does not give (their "needs").
 */
const CHECKS: Record<string, (days: number) => Prisma.Sql> = {
  "DP-A-01": () => q`SELECT b.project_id, b.bill_no, 'Open bill with no follow-up owner', p.hod_user_id FROM ${OPEN_BILL} AND b.owner_user_id IS NULL`,
  "DP-A-02": (days) => q`SELECT b.project_id, b.bill_no, 'Follow-up not started: bill of ' || ${ymd(q`b.bill_date`)}, b.owner_user_id FROM ${OPEN_BILL} AND b.followup_stage = 'Followup Yet To Do' AND ${TODAY} - b.bill_date > ${days}::int`,
  // Since the last stage move, or the bill date when it never moved. A bill not yet started is DP-A-02's, not flagged twice.
  "DP-A-03": (days) => q`
    SELECT b.project_id, b.bill_no, 'No stage change for more than ' || ${days}::int || ' days: still "' || b.followup_stage || '"', b.owner_user_id
    FROM dist_bill b LEFT JOIN (SELECT bill_no, max(at) AS at FROM dist_followup_log WHERE stage_from <> stage_to GROUP BY 1) l ON l.bill_no = b.bill_no
    WHERE b.balance > 0 AND b.followup_stage <> 'Followup Yet To Do' AND ${TODAY} - coalesce((l.at AT TIME ZONE 'Asia/Kolkata')::date, b.bill_date) > ${days}::int`,
  "DP-A-04": (days) => q`SELECT b.project_id, b.bill_no, 'Bill older than ' || ${days}::int || ' days: bill of ' || ${ymd(q`b.bill_date`)}, NULL::text FROM ${OPEN_BILL} AND ${TODAY} - b.bill_date > ${days}::int`,
  "DP-A-05": () => q`SELECT b.project_id, b.bill_no, 'Party bill no is blank or NOT MENTIONED', b.owner_user_id FROM ${OPEN_BILL} AND upper(coalesce(trim(b.party_bill_no), '')) IN ('', 'NOT MENTIONED')`,
  "DP-B-01": () => q`
    SELECT k.project_id, k.contractor_id || '|' || k.project_id, coalesce(c.name, k.contractor_id) || ': ' || k.items || ' item(s) billed above ERP consumption', p.hod_user_id
    FROM (SELECT contractor_id, project_id, count(*) AS items FROM ${ITEM_GAPS} i WHERE billed > consumed GROUP BY 1, 2) k
    LEFT JOIN dist_contractor c ON c.id = k.contractor_id LEFT JOIN dist_project p ON p.id = k.project_id`,
  "DP-B-02": () => q`
    SELECT k.project_id, k.contractor_id || '|' || k.project_id, coalesce(c.name, k.contractor_id) || ': paid above the bills received; his fund requirement shows 0', p.hod_user_id
    FROM ${PAID} k LEFT JOIN dist_contractor c ON c.id = k.contractor_id LEFT JOIN dist_project p ON p.id = k.project_id WHERE k.paid > k.billed`,
  "DP-C-01": () => q`
    SELECT b.project_id, r.id, r.kind || ' retention of bill ' || r.bill_no || ': claimable from ' || ${ymd(q`r.claimable_from`)} || ', not claimed', b.owner_user_id
    FROM dist_retention r LEFT JOIN dist_bill b ON b.bill_no = r.bill_no WHERE r.claimable_from <= ${TODAY} AND r.claimed_on IS NULL AND r.released_on IS NULL`,
  "DP-D-02": () => locations(q`l.jmr_done AND NOT l.survey_done`, "with JMR done but survey not done"),
  "DP-D-03": () => locations(q`coalesce(trim(l.supervisor), '') = '' AND l.supervisor_user_id IS NULL`, "without HOD / supervisor"),
  // "Zero for N days" = N whole days with nothing after the last day material was consumed (today is not over yet).
  "DP-D-05": (days) => q`
    SELECT c.project_id, c.project_id, 'No material consumed since ' || ${ymd(q`max(c.date)`)}, p.hod_user_id
    FROM dist_consumption c LEFT JOIN dist_project p ON p.id = c.project_id WHERE c.date IS NOT NULL GROUP BY c.project_id, p.hod_user_id HAVING ${TODAY} - max(c.date) > ${days}::int`,
};

const validDays = (d: unknown): d is number => typeof d === "number" && Number.isInteger(d) && d > 0 && d <= 3650;

/** Why a rule is or is not raising flags, in the words the rules page shows (lib/tables/defs-dist.ts "dist-rules" says the same in SQL). */
export function ruleState(r: Pick<Rule, "code" | "condition" | "status">): string {
  if (r.status === "replaced") return "Replaced";
  if (r.condition.enforced) return `Enforced ${r.condition.enforced}`;
  if (r.condition.needs) return `Cannot run yet: needs ${r.condition.needs}`;
  if (!CHECKS[r.code]) return "No check written for this code";
  if (r.status !== "approved") return r.status === "off" ? "Switched off" : "Waiting for the MD's approval";
  if ("days" in r.condition && !validDays(r.condition.days)) return "Days to confirm";
  return "Running";
}

/** The rules in force (the newest version of each code). */
export const rulesInForce = (db: DistDb) =>
  db.$queryRaw<Rule[]>(q`SELECT id, code, topic, rule, condition, on_fail AS "onFail", status FROM dist_rule WHERE status <> 'replaced' ORDER BY code, id`);

export type FlagRun = { rules: number; failing: number; raised: number; closed: number };

/**
 * Checks every running rule and brings dist_flag in line, in one statement: a failing thing gets one open flag (its
 * message and owner kept current), an open flag whose thing no longer fails – or whose rule no longer runs – is closed
 * as done. A flag the MD waived stays waived only while the thing goes on failing: once it is put right the waiver is
 * closed too, so the same thing failing again is a new open flag (a waiver of DP-B-01 is the MD's yes to pay: it must not last for ever);
 * that lapse is logged in dist_change. Raising and closing an open flag is kept on the flag's own row (raised_at, closed_by, closed_at), not in dist_change.
 * shortcut: a waiver also covers a gap that grows while it stays open (the message is kept current); reopen such a flag by hand, or key the waiver to the gap, if the MD wants it to lapse.
 */
export async function runFlags(db: DistDb): Promise<FlagRun> {
  const running = [...new Map((await rulesInForce(db)).map((r) => [r.code, r])).values()].filter((r) => ruleState(r) === "Running"); // one per code: the newest
  const parts = running.map((r) => q`SELECT ${r.code}::text, x.* FROM (${CHECKS[r.code](r.condition.days ?? 0)}) x(project_id, ref_key, message, owner_user_id)`);
  const failing = parts.length ? Prisma.join(parts, " UNION ALL ") : q`SELECT NULL::text, NULL::text, NULL::text, NULL::text, NULL::text WHERE false`;
  const [res] = await db.$queryRaw<Omit<FlagRun, "rules">[]>(q`
    WITH f(rule_code, project_id, ref_key, message, owner_user_id) AS (${failing}),
         ins AS (INSERT INTO dist_flag (rule_code, project_id, ref_key, message, owner_user_id) SELECT * FROM f
                 ON CONFLICT (rule_code, ref_key) WHERE status <> 'done'
                 DO UPDATE SET message = EXCLUDED.message, owner_user_id = EXCLUDED.owner_user_id, project_id = EXCLUDED.project_id
                 RETURNING (xmax = 0) AS raised),
         cl AS (UPDATE dist_flag d SET status = 'done', closed_by = CASE WHEN d.status = 'waived' THEN 'rule check (was waived by ' || coalesce(d.closed_by, '?') || ')' ELSE 'rule check' END, closed_at = now()
                WHERE d.status <> 'done' AND NOT EXISTS (SELECT 1 FROM f WHERE f.rule_code = d.rule_code AND f.ref_key = d.ref_key) RETURNING d.id, d.closed_by),
         lg AS (INSERT INTO dist_change ("by", tbl, key, field, old_value, new_value)
                SELECT 'rule check', 'dist_flag', id::text, 'status', 'waived', 'done' FROM cl WHERE closed_by LIKE 'rule check (was waived%')
    SELECT (SELECT count(*) FROM f)::int AS failing, (SELECT count(*) FROM ins WHERE raised)::int AS raised, (SELECT count(*) FROM cl)::int AS closed`);
  return { rules: running.length, ...res };
}

export type RulePatch = { status: string; days: string; rule: string; onFail: string };

/**
 * The MD changes a rule: status, days, wording or what to do on failure. As the CR rules, a rule is never edited in
 * place: the new version is a new row, the old one is kept as replaced, and each changed value is in dist_change.
 * `days` is "" (to confirm) or a whole number. Null = done, else why not.
 */
export async function changeRule(db: DistDb, o: { code: string; who: string; patch: RulePatch }): Promise<string | null> {
  const old = (await rulesInForce(db)).findLast((r) => r.code === o.code);
  if (!old) return "No such rule.";
  const p = o.patch;
  if (!(RULE_STATUSES as readonly string[]).includes(p.status)) return "Choose the status: proposed, approved or off.";
  if (!p.rule.trim() || !p.onFail.trim()) return "A rule needs its wording and what to do on failure.";
  const condition: Condition = { ...old.condition };
  if ("days" in old.condition) {
    const days = p.days.trim() === "" ? null : Number(p.days);
    if (days !== null && !validDays(days)) return "Give the days as a whole number from 1 to 3650, or leave it empty (to confirm).";
    condition.days = days;
  } else if (p.days.trim()) return "This rule has no threshold in days.";
  const days = (c: Condition) => ("days" in c ? (c.days === null ? "to confirm" : String(c.days)) : null);
  const done = await db.$executeRaw(q`
    WITH neu AS (INSERT INTO dist_rule (code, topic, rule, condition, on_fail, given_on, status)
                 SELECT ${old.code}::text, ${old.topic}::text, ${p.rule.trim()}::text, ${JSON.stringify(condition)}::jsonb, ${p.onFail.trim()}::text, ${TODAY}, ${p.status}::text
                 WHERE (${old.status}::text, ${old.rule}::text, ${old.onFail}::text, ${days(old.condition)}::text) IS DISTINCT FROM (${p.status}::text, ${p.rule.trim()}::text, ${p.onFail.trim()}::text, ${days(condition)}::text)
                 RETURNING id),
         upd AS (UPDATE dist_rule r SET status = 'replaced', replaced_by = neu.id FROM neu WHERE r.id = ${old.id} AND r.status <> 'replaced' RETURNING r.id)
    INSERT INTO dist_change ("by", tbl, key, field, old_value, new_value)
    SELECT ${o.who}::text, 'dist_rule', ${old.code}::text, x.field, x.old, x.new
    FROM upd, (VALUES ('status', ${old.status}::text, ${p.status}::text), ('rule', ${old.rule}::text, ${p.rule.trim()}::text), ('on_fail', ${old.onFail}::text, ${p.onFail.trim()}::text),
                      ('days', ${days(old.condition)}::text, ${days(condition)}::text)) x(field, old, new)
    WHERE x.old IS DISTINCT FROM x.new`);
  return done ? null : "Nothing was changed.";
}

export const FLAG_ACTS = ["remark", "waive", "reopen"] as const;
export type FlagAct = (typeof FLAG_ACTS)[number];

/**
 * On one flag: the MD waives it (with the reason) or takes the waiver back; audit writes a remark. A flag is closed as
 * done only by the rule check, when the thing no longer fails. Each is logged in dist_change. Null = done, else why not.
 */
export async function flagAct(db: DistDb, o: { id: number; act: FlagAct; text: string; who: string }): Promise<string | null> {
  const text = o.text.trim();
  if (!Number.isInteger(o.id) || o.id < 1) return "Give the flag's number (the No column).";
  if (o.act !== "reopen" && !text) return o.act === "waive" ? "Write why the flag is waived." : "Write the remark.";
  const from = o.act === "waive" ? "open" : "waived";
  const done =
    o.act === "remark"
      ? await db.$executeRaw(q`INSERT INTO dist_change ("by", tbl, key, field, old_value, new_value) SELECT ${o.who}::text, 'dist_flag', id::text, 'audit_remark', NULL, ${text}::text FROM dist_flag WHERE id = ${o.id}::bigint`)
      : await db.$executeRaw(q`
          WITH u AS (UPDATE dist_flag SET status = ${o.act === "waive" ? "waived" : "open"}, closed_by = ${o.act === "waive" ? o.who : null}::text, closed_at = ${o.act === "waive" ? q`now()` : q`NULL`}
                     WHERE id = ${o.id}::bigint AND status = ${from} RETURNING id)
          INSERT INTO dist_change ("by", tbl, key, field, old_value, new_value)
          SELECT ${o.who}::text, 'dist_flag', id::text, 'status', ${from}::text, ${o.act === "waive" ? `waived: ${text}` : "open"}::text FROM u`);
  return done ? null : o.act === "remark" ? "No such flag." : `No ${from} flag with this number.`;
}
