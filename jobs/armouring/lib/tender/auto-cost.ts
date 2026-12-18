// AI costing made by the app itself, not by a person clicking (Puja, 16-Dec-26: "make sure it's not done by you; the code is built in to
// prepare it automatically"). Whenever the enquiry or quotation desk is opened, a background batch runs after the page is sent: pending
// dockets first, then quoted ones (to compare with the costing team), priority order, newest first; runs made before the spec-based
// costing are made again. At most one batch every 10 minutes (a claim in sync_state), so many readers do not start many batches.
import type { Db } from "./sql.ts";
import { fillEnquiryTypes, type TypeResult } from "./enquiry-type.ts";
import { anthropicClient } from "./mail-extract.ts";
import { processPending, SPEC_COSTING_FROM } from "./pending.ts";

const JOB = "auto-cost";

export async function autoCostBatch(db: Db, today: string, budgetMs = 50_000): Promise<{ ran: boolean; costed?: number; quoted?: number; failed?: number; types?: TypeResult | null }> {
  // claim the slot: only when the last batch started 10 minutes ago or more
  const claimed = (await db.query(
    `INSERT INTO sync_state (job, last_success_at, detail) VALUES ($1, now(), '{}'::jsonb)
     ON CONFLICT (job) DO UPDATE SET last_success_at = now() WHERE sync_state.last_success_at IS NULL OR sync_state.last_success_at < now() - interval '10 minutes'
     RETURNING job`, [JOB])).rows.length > 0;
  if (!claimed) return { ran: false };
  const t0 = Date.now();
  // blank enquiry types first (Puja, 16-Dec-26): the costing below takes the dockets by type. At most a fifth of the batch.
  const types = await fillEnquiryTypes(db, { client: process.env.CLAUDE_API_KEY ? anthropicClient() : null, budgetMs: budgetMs / 5 })
    .catch((e) => { console.error("[EnquiryType]", e); return null; });
  // half the batch for pending dockets, the rest for quoted ones, so the quoted dockets do not wait for every pending one
  const p = await processPending(db, { today, budgetMs: Math.max(5_000, (budgetMs - (Date.now() - t0)) / 2), actor: "auto-cost", redoBefore: SPEC_COSTING_FROM });
  const q = await processPending(db, { today, budgetMs: Math.max(5_000, budgetMs - (Date.now() - t0)), actor: "auto-cost", quoted: true, redoBefore: SPEC_COSTING_FROM });
  const out = { ran: true, costed: p.costed, quoted: q?.costed ?? 0, failed: p.failed.length + (q?.failed.length ?? 0), types };
  await db.query(`UPDATE sync_state SET detail = $2::jsonb WHERE job = $1`, [JOB, JSON.stringify({ ...out, at: new Date().toISOString() })]);
  return out;
}
