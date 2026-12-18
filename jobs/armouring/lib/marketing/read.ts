// What the Marketing pages read besides their lists (lib/tables/defs-marketing.ts). Plain SQL over `Db` (lib/tender/sql.ts).
import type { Db } from "../tender/sql.ts";
import type { Values } from "./registers.ts";
import type { MarketingRules } from "./rules.ts";
import { CLOSED_STAGES, PRE_BID_STAGES, STAGES } from "./stages.ts";

/**
 * Is the table there? The migrations are written but applied by the owner, so until then a page shows a notice
 * instead of failing (MD mail 14-Dec-26 build: nothing here is run against a database by the build itself).
 */
export const ready = async (db: Db, table: string) => (await db.query("SELECT to_regclass($1) IS NOT NULL AS ok", [`public.${table}`])).rows[0].ok === true;
export const NOT_READY = (migration: string) => `This page's tables are not in the database yet (migration ${migration} is written but not applied).`;

export const readRow = async (db: Db, table: string, pk: string, id: string): Promise<Values | null> =>
  (await db.query(`SELECT to_jsonb(t) AS row FROM "${table}" t WHERE "${pk}"::text = $1`, [id])).rows[0]?.row ?? null;

export type HomeFigures = { open: number; closing: number; decisionsWaiting: number; l1Pending: number; supplies: number; suppliesVerified: number };

/** §10 Marketing home tiles. Certificate drive (§5.9) = past supplies with a Verified certificate ÷ all past supplies. */
export async function homeFigures(db: Db, today: string, rules: MarketingRules): Promise<HomeFigures> {
  const [t] = (
    await db.query(
      `SELECT count(*) FILTER (WHERE NOT stage = ANY($1::text[]))::int AS open,
              count(*) FILTER (WHERE stage = ANY($2::text[]) AND last_submission_date - $3::date BETWEEN 0 AND $4::int)::int AS closing,
              count(*) FILTER (WHERE stage = 'L1')::int AS l1
       FROM mkt_tender`,
      [[...CLOSED_STAGES], [...PRE_BID_STAGES], today, rules.days_left_red],
    )
  ).rows;
  const [d] = (await db.query("SELECT count(*)::int AS n FROM mkt_bid_decision WHERE decision IS NULL OR decision = 'Hold'")).rows;
  const [s] = (
    await db.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE verified)::int AS verified
       FROM (SELECT coalesce(bool_or(v.verification_status = 'Verified'), false) AS verified
             FROM "SupplyHistory" s LEFT JOIN "_CertSupplyHistory" l ON l."B" = s.id LEFT JOIN mkt_cert_verification v ON v.certificate_id = l."A"
             WHERE btrim(coalesce(s."partyName", '')) <> ''
             GROUP BY btrim(s."partyName"), coalesce(btrim(s."partyRefNo"), ''), coalesce(btrim(s."itemSchedule"), '')) x`,
    )
  ).rows;
  return { open: t.open, closing: t.closing, decisionsWaiting: d.n, l1Pending: t.l1, supplies: s.total, suppliesVerified: s.verified };
}

/**
 * §10 home tile "money locked in BG / EMD": BGs not released plus EMDs not refunded (an EMD written off in ERP is
 * still not back, so it counts). Amounts are added as typed: the registers hold rupees.
 * shortcut: "locked" is this build's reading (the pack gives no definition), change the two filters when the MD defines it.
 */
export async function lockedMoney(db: Db): Promise<{ bg: number; emd: number }> {
  return (
    await db.query(
      `SELECT (SELECT coalesce(sum(amount), 0)::float8 FROM mkt_bg WHERE released_on IS NULL) AS bg,
              (SELECT coalesce(sum(amount), 0)::float8 FROM mkt_emd WHERE refunded_on IS NULL) AS emd`,
    )
  ).rows[0];
}

/** /flow (§9): the tenders at each stage of the Marketing flow, in the flow's own order. */
export async function stageCounts(db: Db): Promise<{ stage: string; n: number }[]> {
  const rows = (await db.query("SELECT stage, count(*)::int AS n FROM mkt_tender GROUP BY stage")).rows as { stage: string; n: number }[];
  return STAGES.flatMap((s) => rows.filter((r) => r.stage === s));
}

export type WaitingDecision = { id: string; proposal: string; reason: string; proposedBy: string; held: boolean; note: string | null; tenderId: string; tenderRef: string; client: string | null; work: string | null; emd: number | null; currency: string; fit: string; lastDate: string | null; waiting: number };

/** R9: the one proposal the approver sees now: fresh ones before held ones, the nearest last date first. */
export async function nextDecision(db: Db): Promise<WaitingDecision | null> {
  const r = (
    await db.query(
      `SELECT d.id::text AS id, d.proposal, d.reason, d.proposed_by AS "proposedBy", d.decision IS NOT NULL AS held, d.note, t.id::text AS "tenderId", t.tender_ref AS "tenderRef",
              t.client_name AS client, t.work_description AS work, t.emd_amount::float8 AS emd, t.currency, t.fit_result AS fit, to_char(t.last_submission_date, 'YYYY-MM-DD') AS "lastDate",
              count(*) OVER ()::int AS waiting
       FROM mkt_bid_decision d JOIN mkt_tender t ON t.id = d.tender_id
       WHERE d.decision IS NULL OR d.decision = 'Hold'
       ORDER BY (d.decision IS NOT NULL), t.last_submission_date NULLS LAST, d.id LIMIT 1`,
    )
  ).rows[0];
  return r ?? null;
}
