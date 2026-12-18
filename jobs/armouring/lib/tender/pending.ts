// Pending dockets (Puja, 15-Dec-26): no quotation no. = not quoted yet; no costing = not costed yet.
// The pending run takes the not-costed ones by priority (Laser Tender, Purchase, Tender, Budgetary; newest first within each), proposes items on app dockets (Smartsheet dockets keep Smartsheet's own items: those rows are read-only here), checks the
// base date of variable lines, and makes the draft costing. It stops at its time budget and carries on in the next run.
// Backlog dockets have no mail text in the app, so the base-date check cannot pass its second check: no client is mailed from here.
import type { Db } from './sql.ts';
import { proposeItems } from './item-propose.ts';
import { ensureBaseDates } from './pv-base-date.ts';
import { draftCosting } from './costing/run.ts';

/** Live, not quoted, not lost, not awarded. */
export const PENDING_WHERE = `e.deleted_at IS NULL AND nullif(btrim(e.quotation_no), '') IS NULL AND e.lost_still_scope IS DISTINCT FROM 'LOST'
  AND NOT EXISTS (SELECT 1 FROM "SmartsheetTender" t WHERE t."docketNumber" = e.docket_no AND nullif(btrim(t."contractNo"), '') IS NOT NULL)`;
// Priority (Puja, 15-Dec-26): 1 Laser Tender (our own tenders), 2 Purchase, 3 Tender (client's enquiry for a tender), 4 Budgetary (offer only).
const ORDER = `CASE WHEN e.enquiry_category ILIKE 'laser tender' THEN 1 WHEN e.enquiry_category ILIKE 'purchase' THEN 2 WHEN e.enquiry_category ILIKE 'tender' THEN 3
  WHEN e.enquiry_category ILIKE 'b%dgetary' THEN 4 ELSE 5 END, e.enquiry_date DESC NULLS LAST, e.docket_no DESC`;

export interface PendingResult { pending: number; notCosted: number; done: number; costed: number; failed: { docket: string; reason: string }[]; stoppedAtBudget: boolean }

/**
 * opts.types: only these enquiry types (e.g. Purchase, Laser Tender); opts.sinceDays: enquiry date within that many days;
 * opts.recost: also re-cost dockets already costed, at today's rates, unless costed today ("update all pending costings as on date", Puja, 15-Dec-26).
 */
/** Quoted dockets (Puja, 16-Dec-26: "even if the costing was already done, cost against the respective dockets"): live, with a quotation. */
export const QUOTED_WHERE = `e.deleted_at IS NULL AND nullif(btrim(e.quotation_no), '') IS NOT NULL`;
/** The day costing moved to consumption assessed from the spec: runs made before it are made again. */
export const SPEC_COSTING_FROM = '2026-12-16';

export async function processPending(db: Db, opts: { today: string; budgetMs?: number; limit?: number; actor?: string; types?: string[]; sinceDays?: number; recost?: boolean; quoted?: boolean; redoBefore?: string }): Promise<PendingResult> {
  const WHERE = opts.quoted ? QUOTED_WHERE : PENDING_WHERE;
  const t0 = Date.now(), budget = opts.budgetMs ?? 240_000, actor = opts.actor ?? 'pending-run';
  const counts = (await db.query(`SELECT count(*)::int AS pending, count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM costing_run r WHERE r.docket_no = e.docket_no))::int AS not_costed
      FROM enquiry e WHERE ${WHERE}`)).rows[0];
  const dockets = (await db.query(`SELECT e.docket_no, e.master FROM enquiry e
      WHERE ${WHERE}
        AND NOT EXISTS (SELECT 1 FROM costing_run r WHERE r.docket_no = e.docket_no AND (NOT $2 OR (r.created_at AT TIME ZONE 'Asia/Kolkata')::date >= $5::date)
                          AND ($6::date IS NULL OR (r.created_at AT TIME ZONE 'Asia/Kolkata')::date >= $6::date)
                          -- costed before freight was worked out (16-Dec-26) though a line has its delivery PIN: costed once more
                          AND NOT (r.revision = (SELECT max(x.revision) FROM costing_run x WHERE x.docket_no = e.docket_no)
                            AND EXISTS (SELECT 1 FROM enquiry_item i WHERE i.docket_no = e.docket_no AND i.deleted_at IS NULL AND replace(i.destination_pin_code, ' ', '') ~ '[0-9]{6}')
                            AND EXISTS (SELECT 1 FROM item_costing c WHERE c.run_id = r.id AND c.breakdown->>'warnings' LIKE '%OPEN_QUESTIONS Q10%')))
        -- a docket waits a day only for missing data (no lines, no ERP item); a failure of the app itself is retried at once
        AND NOT EXISTS (SELECT 1 FROM pending_run_log l WHERE l.docket_no = e.docket_no AND l.outcome = 'NOT COSTED' AND l.note ~ '^no (item lines|ERP item)' AND l.run_at > now() - interval '1 day')
        AND ($3::text[] IS NULL OR lower(btrim(e.enquiry_category)) = ANY ($3::text[]))
        AND ($4::int IS NULL OR e.enquiry_date >= $5::date - $4::int)
      ORDER BY ${ORDER} LIMIT $1`, [opts.limit ?? 500, !!opts.recost, opts.types?.map(t => t.trim().toLowerCase()) ?? null, opts.sinceDays ?? null, opts.today, opts.redoBefore ?? null])).rows as { docket_no: string; master: string }[];
  const res: PendingResult = { pending: counts.pending, notCosted: counts.not_costed, done: 0, costed: 0, failed: [], stoppedAtBudget: false };
  for (const d of dockets) {
    if (Date.now() - t0 > budget) { res.stoppedAtBudget = true; break; }
    const notes: string[] = [];
    try {
      if (d.master === 'dashboard') await proposeItems(db, d.docket_no);
      const b = await ensureBaseDates(db, d.docket_no, null, {});
      if (b.status !== 'NOT_NEEDED') notes.push(`base date: ${b.note}`);
      const live = (await db.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE nullif(btrim(propose_erp_item), '') IS NOT NULL)::int AS proposed
          FROM enquiry_item WHERE docket_no = $1 AND deleted_at IS NULL`, [d.docket_no])).rows[0];
      if (!live.n) throw new Error('no item lines yet');
      if (!live.proposed) throw new Error('no ERP item proposed on any line yet');
      await draftCosting(db, d.docket_no, actor, opts.today);
      res.costed++;
      await log(db, d.docket_no, 'COSTED', notes.join('; ') || null);
    } catch (e) {
      const reason = (e as Error).message;
      res.failed.push({ docket: d.docket_no, reason });
      await log(db, d.docket_no, 'NOT COSTED', [reason, ...notes].join('; '));
    }
    res.done++;
  }
  return res;
}

const log = (db: Db, docket: string, outcome: string, note: string | null) => db.query(
  `INSERT INTO pending_run_log (docket_no, outcome, note, run_at) VALUES ($1,$2,$3, now())
   ON CONFLICT (docket_no) DO UPDATE SET outcome = EXCLUDED.outcome, note = EXCLUDED.note, run_at = now()`, [docket, outcome, note?.slice(0, 1000) ?? null]);
