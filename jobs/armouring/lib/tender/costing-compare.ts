// AI costing vs the costing team's sheet, per docket (Puja, 15-Dec-26): the AI sheet = the latest costing_run, the team's = the
// newest "Upload Costing Sheet" link of the "Cost" form (sheet_snapshot COST_UPLOAD). The jobs take the last month; a click on one
// docket (app/api/enquiry/costing-compare) takes that docket, of any age (user, 16-Dec-26). Result in costing_compare.
import { google } from "googleapis";
import type { Db } from "./sql.ts";
import { parseTeamSheet } from "./costing/team-sheet.ts";
import { compareCosting, type AiItem } from "./costing/compare.ts";
import { DOC_STATES } from "../tables/defs-tender.ts";

export type Download = (fileId: string) => Promise<Buffer>;

export const driveFileId = (link: string) => link.match(/[?&]id=([\w-]+)/)?.[1] ?? link.match(/\/d\/([\w-]+)/)?.[1] ?? null;

/** The file through the app's service account acting as COSTING_DRIVE_USER (the folder the "Cost" form fills is theirs). */
export const driveDownload: Download = async (fileId) => {
  // The costing upload account (service account acting as COSTING_DRIVE_USER) when set, else the tender sync's service account.
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || process.env.TENDER_GOOGLE_CLIENT_EMAIL;
  const key = (process.env.GOOGLE_SERVICE_ACCOUNT_KEY || process.env.TENDER_GOOGLE_PRIVATE_KEY)?.replace(/\\n/g, "\n");
  const subject = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ? process.env.COSTING_DRIVE_USER?.trim() || undefined : undefined;
  if (!email || !key) throw new Error("No Google service account is set (GOOGLE_SERVICE_ACCOUNT_* or TENDER_GOOGLE_*)");
  const drive = google.drive({ version: "v3", auth: new google.auth.JWT({ email, key, scopes: ["https://www.googleapis.com/auth/drive.readonly"], subject }) });
  try {
    await drive.files.get({ fileId, fields: "id", supportsAllDrives: true });
  } catch {
    throw new Error(`the costing sheet is not readable by ${subject ?? email}: share the "Upload Costing Sheet (File responses)" folder with it as Viewer`);
  }
  const meta = await drive.files.get({ fileId, fields: "mimeType", supportsAllDrives: true });
  const res = meta.data.mimeType === "application/vnd.google-apps.spreadsheet"
    ? await drive.files.export({ fileId, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }, { responseType: "arraybuffer" })
    : await drive.files.get({ fileId, alt: "media", supportsAllDrives: true }, { responseType: "arraybuffer" });
  return Buffer.from(res.data as ArrayBuffer);
};

/** The latest AI run of a docket, item by item, in the comparison's shape. */
export async function aiItems(db: Db, runId: number | string): Promise<AiItem[]> {
  const items = (await db.query(
    `SELECT ic.id::text, ic.it_code, coalesce(ic.erp_item, '') AS erp_item, ic.price_ex_gst::float8 AS price, ic.ex_works::float8 AS exw, ic.rm_cost::float8 AS rm,
            ic.drum_cost::float8 AS drum, ic.freight::float8 AS freight, ic.inputs
       FROM item_costing ic WHERE ic.run_id = $1 ORDER BY ic.it_code`, [runId])).rows;
  const rms = (await db.query(
    `SELECT item_costing_id::text AS id, rm_name, consumption::float8 AS kg, rate::float8 AS rate FROM rm_detail
      WHERE item_costing_id IN (SELECT id FROM item_costing WHERE run_id = $1)`, [runId])).rows;
  return items.map((i) => {
    const p = i.inputs?.pct ?? {}, days = Number(i.inputs?.interest?.statedCreditDays ?? 0);
    // drum and freight are per unit in the engine; per km for km lines (the costing's own basis)
    return {
      itCode: i.it_code, itemCode: String(i.erp_item).split("@").pop()!.trim(), erpName: String(i.erp_item).split("@")[0].trim(),
      priceExGst: i.price, exWorks: i.exw, rmCost: i.rm, drumPerKm: i.inputs?.drumCostPerUnit ?? null, freight: i.inputs?.freightPerUnit ?? null,
      pct: { extra: Number(p.extra ?? 0), mfg: Number(p.mfg ?? 0), prof: Number(p.profit ?? 0), intt: days / 3000, insp: Number(p.insp ?? 0), ttr: Number(p.ttr ?? 0) },
      rms: rms.filter((r) => r.id === i.id).map((r) => ({ name: r.rm_name, kg: r.kg, rate: r.rate })),
    };
  });
}

export interface CompareRun { compared: number; errors: { docket: string; error: string }[]; skipped: number }

/** A docket's stored comparison, as the Compare window shows it; its differences are the shared table "tq-costing-diff". `stale`: a newer AI revision or team sheet. */
export type CostingCompareInfo = { status: "ok" | "error"; gap: string; summary: string; at: string; stale: boolean; tab: string | null; baseDate: string | null };
export async function costingCompareInfo(db: Db, docket: string): Promise<CostingCompareInfo | null> {
  return ((await db.query(
    `SELECT c.status, ${DOC_STATES.gap} AS gap, coalesce(c.summary, '') AS summary, to_char(c.compared_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, c.detail->>'tab' AS tab, c.detail->>'teamBaseDate' AS "baseDate",
            (c.ai_run_id IS DISTINCT FROM (SELECT r.id FROM costing_run r WHERE r.docket_no = e.docket_no ORDER BY r.revision DESC LIMIT 1)
             OR c.team_link IS DISTINCT FROM (SELECT btrim(u.data->>'Upload Costing Sheet') FROM sheet_snapshot u WHERE u.sheet_key = 'COST_UPLOAD' AND u.tab_name = 'Cost'
                  AND upper(btrim(u.data->>'ENQ Docket No')) = upper(btrim(e.docket_no)) AND btrim(coalesce(u.data->>'Upload Costing Sheet', '')) <> '' ORDER BY u.row_no DESC LIMIT 1)) AS stale
       FROM enquiry e JOIN costing_compare c ON c.docket_no = e.docket_no WHERE btrim(e.docket_no) = $1 AND e.deleted_at IS NULL`, [docket])).rows[0] as CostingCompareInfo | undefined) ?? null;
}

/** `docket`: only this one, whatever its age and even when compared already. */
export async function compareCostings(db: Db, opts: { today: string; docket?: string; days?: number; limit?: number; download?: Download; force?: boolean }): Promise<CompareRun> {
  const download = opts.download ?? driveDownload;
  const todo = (await db.query(
    `WITH team AS (
       SELECT DISTINCT ON (upper(btrim(data->>'ENQ Docket No'))) upper(btrim(data->>'ENQ Docket No')) AS docket, btrim(data->>'Upload Costing Sheet') AS link
         FROM sheet_snapshot WHERE sheet_key = 'COST_UPLOAD' AND tab_name = 'Cost'
          AND btrim(coalesce(data->>'ENQ Docket No', '')) <> '' AND btrim(coalesce(data->>'Upload Costing Sheet', '')) <> ''
        ORDER BY 1, row_no DESC),
     ai AS (SELECT DISTINCT ON (docket_no) docket_no, id FROM costing_run ORDER BY docket_no, revision DESC)
     SELECT e.docket_no, ai.id::text AS run_id, team.link
       FROM enquiry e JOIN ai ON ai.docket_no = e.docket_no JOIN team ON team.docket = upper(btrim(e.docket_no))
       LEFT JOIN costing_compare cc ON cc.docket_no = e.docket_no
      WHERE e.deleted_at IS NULL AND ($5::text IS NULL OR btrim(e.docket_no) = $5) AND ($5::text IS NOT NULL OR e.enquiry_date >= $1::date - $2::int)
        AND ($3 OR cc.docket_no IS NULL OR cc.status = 'error' OR cc.compared_at < now() - interval '30 minutes' OR cc.ai_run_id IS DISTINCT FROM ai.id OR cc.team_link IS DISTINCT FROM team.link)
      ORDER BY e.enquiry_date DESC LIMIT $4`, [opts.today, opts.days ?? 30, !!opts.force || !!opts.docket, opts.limit ?? 200, opts.docket ?? null])).rows;
  const out: CompareRun = { compared: 0, errors: [], skipped: 0 };
  for (const t of todo) {
    const save = (status: "ok" | "error", summary: string, maxDiff: number | null, detail: object) => db.query(
      `INSERT INTO costing_compare (docket_no, ai_run_id, team_link, status, summary, max_diff_pct, detail, compared_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb, now())
       ON CONFLICT (docket_no) DO UPDATE SET ai_run_id = EXCLUDED.ai_run_id, team_link = EXCLUDED.team_link, status = EXCLUDED.status, summary = EXCLUDED.summary,
         max_diff_pct = EXCLUDED.max_diff_pct, detail = EXCLUDED.detail, compared_at = now()`,
      [t.docket_no, t.run_id, t.link, status, summary, maxDiff, JSON.stringify(detail)]);
    try {
      const id = driveFileId(t.link);
      if (!id) throw new Error(`not a Drive link: ${t.link}`);
      const sheet = parseTeamSheet(await download(id));
      const cmp = compareCosting(await aiItems(db, t.run_id), sheet.items);
      await save("ok", cmp.summary, cmp.maxAbsDiffPct, { tab: sheet.tab, teamBaseDate: sheet.baseDate, items: cmp.items });
      out.compared++;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await save("error", `not compared: ${msg}`, null, {});
      out.errors.push({ docket: t.docket_no, error: msg });
    }
  }
  return out;
}
