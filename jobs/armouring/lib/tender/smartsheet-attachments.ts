// Every attachment already in Smartsheet, annexed to its docket in the app (Puja, 15-Dec-26).
// Reads the attachment list of the Sales Enquiry sheet and the item-list sheets (row files, links, and files in row comments),
// matches each to its docket by the row's Smartsheet id (enquiry.smartsheet_row_id / enquiry_item.smartsheet_row_id), and keeps
// one row per attachment in `attachment` (source 'smartsheet'). Files stay in Smartsheet: storage_path is 'smartsheet:<sheet>:<id>'
// and a click asks Smartsheet for a fresh download link (its links expire). Links (Drive, web) are kept as they are.
// Safe to repeat: an attachment already annexed is only refreshed.
import type { Db } from './sql.ts';
import { SMARTSHEETS, ssGet, token } from './sync/smartsheet.ts';

export interface SsAttachment {
  id: number; name: string; attachmentType: string; parentType: string; parentId: number;
  sizeInKb?: number; url?: string; createdAt?: string; createdBy?: { email?: string; name?: string };
}
type Get = (path: string) => Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface AttachSyncResult { sheets: number; listed: number; annexed: number; updated: number; noDocket: number; notes: string[] }

/** One sheet's attachments (all pages) and the row of each comment (comment attachments are listed under the comment). */
async function listSheet(get: Get, sheetId: string): Promise<{ list: SsAttachment[]; commentRow: Map<number, number> }> {
  const list: SsAttachment[] = [];
  for (let page = 1; ; page++) {
    const j = await get(`/sheets/${sheetId}/attachments?pageSize=1000&page=${page}`);
    list.push(...((j.data ?? []) as SsAttachment[]));
    if (page >= (j.totalPages ?? 1)) break;
  }
  const commentRow = new Map<number, number>();
  if (list.some(a => a.parentType === 'COMMENT')) {
    for (let page = 1; ; page++) {
      const j = await get(`/sheets/${sheetId}/discussions?include=comments&pageSize=1000&page=${page}`);
      for (const d of (j.data ?? []) as { parentId: number; parentType: string; comments?: { id: number }[] }[])
        if (d.parentType === 'ROW') for (const c of d.comments ?? []) commentRow.set(c.id, d.parentId);
      if (page >= (j.totalPages ?? 1)) break;
    }
  }
  return { list, commentRow };
}

export async function syncSmartsheetAttachments(db: Db, opts: { dryRun?: boolean; get?: Get } = {}): Promise<AttachSyncResult> {
  const get: Get = opts.get ?? (() => { const t = token(); return (p: string) => ssGet(p, t); })();
  const res: AttachSyncResult = { sheets: 0, listed: 0, annexed: 0, updated: 0, noDocket: 0, notes: [] };
  for (const cfg of SMARTSHEETS.filter(s => s.kind === 'sales_enquiry' || s.kind === 'item_list')) {
    let sheet: Awaited<ReturnType<typeof listSheet>>;
    try { sheet = await listSheet(get, cfg.sheetId); } catch (e) { res.notes.push(`${cfg.name}: ${(e as Error).message}`); continue; }
    res.sheets++; res.listed += sheet.list.length;
    const rows = sheet.list.map(a => ({ a, rowId: a.parentType === 'ROW' ? a.parentId : a.parentType === 'COMMENT' ? sheet.commentRow.get(a.parentId) ?? null : null }));
    const rowIds = [...new Set(rows.map(r => r.rowId).filter((x): x is number => x != null))].map(String);
    const where = cfg.kind === 'sales_enquiry'
      ? `SELECT smartsheet_row_id::text AS row_id, docket_no, NULL::bigint AS item_id FROM enquiry WHERE source_sheet_id::text = $1 AND smartsheet_row_id::text = ANY($2)`
      : `SELECT smartsheet_row_id::text AS row_id, docket_no, id AS item_id FROM enquiry_item WHERE source_sheet_id::text = $1 AND smartsheet_row_id::text = ANY($2)`;
    const byRow = new Map((rowIds.length ? (await db.query(where, [cfg.sheetId, rowIds])).rows : []).map(r => [String(r.row_id), r as { docket_no: string; item_id: string | null }]));
    for (const { a, rowId } of rows) {
      const hit = rowId != null ? byRow.get(String(rowId)) : undefined;
      if (!hit?.docket_no) { res.noDocket++; continue; }
      if (opts.dryRun) { res.annexed++; continue; }
      const path = a.attachmentType === 'FILE' ? `smartsheet:${cfg.sheetId}:${a.id}` : (a.url ?? `smartsheet:${cfg.sheetId}:${a.id}`);
      const r = await db.query(
        `INSERT INTO attachment (id, docket_no, item_id, kind, filename, storage_path, bytes, source, smartsheet_attachment_id, uploaded_by, uploaded_at)
         VALUES (nextval('attachment_id_seq'), $1, $2::bigint, $3, $4, $5, $6, 'smartsheet', $7::bigint, $8, coalesce($9::timestamptz, now()))
         ON CONFLICT (smartsheet_attachment_id) WHERE smartsheet_attachment_id IS NOT NULL
         DO UPDATE SET docket_no = EXCLUDED.docket_no, item_id = EXCLUDED.item_id, kind = EXCLUDED.kind, filename = EXCLUDED.filename, storage_path = EXCLUDED.storage_path, bytes = EXCLUDED.bytes
         RETURNING (xmax = 0) AS inserted`,
        [hit.docket_no, hit.item_id, `${a.attachmentType}${a.parentType === 'COMMENT' ? ' (comment)' : ''}`, a.name, path,
          a.sizeInKb != null ? Math.round(a.sizeInKb * 1024) : null, String(a.id), a.createdBy?.email ?? a.createdBy?.name ?? null, a.createdAt ?? null]);
      if (r.rows[0]?.inserted) res.annexed++; else res.updated++;
    }
  }
  if (res.noDocket) res.notes.push(`${res.noDocket} attachments are on rows not yet in the app (the next Smartsheet import brings those rows)`);
  return res;
}

/** Where a click on an annexed attachment goes: a fresh Smartsheet download link for a file, else the stored link. */
export async function attachmentTarget(db: Db, id: string, get?: Get): Promise<string | null> {
  if (!/^\d+$/.test(id)) return null;
  const a = (await db.query(`SELECT storage_path FROM attachment WHERE id::text = $1`, [id])).rows[0];
  if (!a) return null;
  const m = /^smartsheet:(\d+):(\d+)$/.exec(String(a.storage_path));
  if (!m) return /^https?:\/\//i.test(a.storage_path) ? a.storage_path : null;
  const g: Get = get ?? (() => { const t = token(); return (p: string) => ssGet(p, t); })();
  return (await g(`/sheets/${m[1]}/attachments/${m[2]}`)).url ?? null;
}
