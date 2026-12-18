// The costing Excel files on the office share ("COSTING & INVOLVEMENT"), for the dockets the Google Sheets give no link for
// (laser-tender services/costingFileFinder.mjs, scripts/scanCostingFiles.mjs). The deployed app cannot read the share, so the
// office scheduler (infrastructure ofelia/scripts/api/armouring-costing.sh) lists it and sends the listing here; we answer
// which file belongs to which docket; it sends those files; we put each in Google Drive and store its link in
// "SmartsheetTender"."attachmentUrl". laser-tender stored an encrypted office path ("ENC1...") only its own server could
// open; such a docket is searched again here and gets the Drive link in its place.
import { Readable } from "node:stream";
import { google } from "googleapis";
import type { Db } from "./sql.ts";
import { extractNumericDocket } from "./sync/costing.ts";

export const COSTING_FILES_JOB = "costing:files";
const EXCEL = /\.xlsx?$/i;
const parts = (p: string) => p.split(/[\\/]/);
const baseName = (p: string) => parts(p).pop() ?? "";
const WANTS_FILE = `(btrim(coalesce("attachmentUrl", '')) IN ('', '-') OR "attachmentUrl" LIKE 'ENC1.%')`;

/**
 * laser-tender services/costingFileFinder.mjs:86-187, on a listing in place of a folder walk. An Excel file whose name has
 * "cost" and the docket's number as a whole number. The docket's year folders first ("...-25-26" -> "2025-26", then "2026-27"):
 * there a name "costing_<number>" wins, else the first match; only when they hold nothing, the same over the whole share.
 * Changed: "costing_<number>" is matched in any letter case.
 */
export function pickCostingFile(docketNumber: string, paths: string[]): string | null {
  const n = extractNumericDocket(docketNumber);
  if (!n) return null;
  const whole = new RegExp(`(^|[^0-9])${n}([^0-9]|$)`);
  const exact = new RegExp(`costing[ _-]${n}([^0-9]|$)`, "i");
  const hits = paths.filter((p) => EXCEL.test(p) && /cost/i.test(baseName(p)) && whole.test(baseName(p)));
  const isExact = (p: string) => exact.test(baseName(p).replace(EXCEL, ""));
  const fy = docketNumber.trim().match(/(\d{2})-(\d{2})$/);
  let loose: string | undefined;
  for (const year of fy ? [`20${fy[1]}-${fy[2]}`, `20${fy[2]}-${String(Number(fy[2]) + 1).padStart(2, "0")}`] : []) {
    const here = hits.filter((p) => parts(p)[0] === year);
    const found = here.find(isExact);
    if (found) return found;
    loose ??= here[0];
  }
  return loose ?? hits.find(isExact) ?? hits[0] ?? null;
}

export interface CostingPick { id: string; docketNumber: string; path: string }

/** The share's listing (paths relative to it, one per line as `find` prints them) -> the file to send for each docket without a link. */
export async function costingFilesToUpload(db: Db, listing: string[]): Promise<CostingPick[]> {
  const started = new Date();
  // A tab or line break would break the line-per-file answer; sorted, so the same listing always gives the same file.
  const paths = listing.map((p) => p.trim().replace(/^\.[\\/]/, "")).filter((p) => p && !/[\u0000-\u001f]/.test(p)).sort();
  const { rows } = await db.query(`SELECT id, btrim("docketNumber") AS "docketNumber" FROM "SmartsheetTender" WHERE btrim(coalesce("docketNumber", '')) <> '' AND ${WANTS_FILE}`);
  const picks = (rows as { id: string; docketNumber: string }[]).flatMap((r) => {
    const path = pickCostingFile(r.docketNumber, paths);
    return path ? [{ ...r, path }] : [];
  });
  await db.query("INSERT INTO sync_log(job,started_at,finished_at,ok,rows_read,rows_written,message) VALUES ($1,$2,now(),true,$3,$4,$5)", [
    COSTING_FILES_JOB, started, paths.length, picks.length, `${rows.length} dockets without a link, ${picks.length} with a file on the share`,
  ]);
  return picks;
}

// Where the costing files already are in Drive: "COST (File responses)" / "Upload Costing Sheet (File responses)", the folder the
// costing upload form (the "Cost" sheet of sync/costing.ts) fills. Every Drive costing link we hold points into it (15-Dec-26).
export const COSTING_DRIVE_FOLDER = "0B4u3FecMqo1bflZjc3ZXUkt1ZEZ5ZC1HQlBBSlNSRElqc3BqVnVqX2thUDVndWQ3c2dXeU0";

/**
 * Into that folder; who may open the link is decided by the folder's sharing. The folder is in a person's Drive and a service
 * account has no storage of its own (limit 0), so it cannot own a file there: the app's service account acts as
 * COSTING_DRIVE_USER (domain-wide delegation, as lib/mail/gmail.ts), a Workspace user who may add files to the folder.
 */
export async function putInDrive(name: string, bytes: Buffer, description: string, folder = COSTING_DRIVE_FOLDER): Promise<string> {
  const res = await driveAsUser().files.create({
    supportsAllDrives: true,
    requestBody: { name, parents: [folder], description },
    media: { mimeType: /\.pdf$/i.test(name) ? "application/pdf" : /\.xls$/i.test(name) ? "application/vnd.ms-excel" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", body: Readable.from(bytes) },
    fields: "id",
  });
  if (!res.data.id) throw new Error("Drive returned no file id");
  return `https://drive.google.com/open?id=${res.data.id}`; // the shape of the form's own links
}

function driveAsUser() {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = process.env.GOOGLE_SERVICE_ACCOUNT_KEY?.replace(/\\n/g, "\n");
  const subject = process.env.COSTING_DRIVE_USER?.trim();
  if (!email || !key || !subject) throw new Error("GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_SERVICE_ACCOUNT_KEY / COSTING_DRIVE_USER are not set");
  return google.drive({ version: "v3", auth: new google.auth.JWT({ email, key, scopes: ["https://www.googleapis.com/auth/drive"], subject }) });
}

const DRAWINGS_FOLDER = "Generated CSD and drum drawings";
/** The folder of the saved drawings: DRAWINGS_DRIVE_FOLDER_ID, else the one of that name in COSTING_DRIVE_USER's Drive, made the first time (user, 16-Dec-26). */
export async function drawingsFolder(): Promise<string> {
  const set = process.env.DRAWINGS_DRIVE_FOLDER_ID?.trim();
  if (set) return set;
  const drive = driveAsUser(), mimeType = "application/vnd.google-apps.folder";
  const found = await drive.files.list({ q: `name = '${DRAWINGS_FOLDER}' and mimeType = '${mimeType}' and 'me' in owners and trashed = false`, orderBy: "createdTime", pageSize: 1, fields: "files(id)" });
  const id = found.data.files?.[0]?.id ?? (await drive.files.create({ requestBody: { name: DRAWINGS_FOLDER, mimeType }, fields: "id" })).data.id;
  if (!id) throw new Error("Drive returned no folder id");
  return id;
}

export type CostingUpload = { ok: true; url: string } | { ok: false; status: number; error: string };

/**
 * One file sent by the scheduler: into Drive, its link on the docket. Refused: a docket that has a link by now, a file whose
 * name is not that docket's costing file, bytes that are not an Excel workbook.
 * shortcut: a failure between Drive and our update leaves an unlinked copy in the folder and the next run uploads it again;
 * look the name up in the folder first if that ever shows.
 */
export async function uploadCostingFile(db: Db, id: string, path: string, bytes: Buffer, put = putInDrive): Promise<CostingUpload> {
  const row = (await db.query(`SELECT btrim("docketNumber") AS "docketNumber" FROM "SmartsheetTender" WHERE id = $1 AND ${WANTS_FILE}`, [id])).rows[0] as { docketNumber: string } | undefined;
  if (!row) return { ok: false, status: 409, error: "no such docket, or it has a costing link already" };
  if (pickCostingFile(row.docketNumber ?? "", [path]) !== path) return { ok: false, status: 400, error: `not a costing file of docket ${row.docketNumber}` };
  const magic = bytes.subarray(0, 4).toString("hex");
  if (magic !== "504b0304" && magic !== "d0cf11e0") return { ok: false, status: 400, error: "not an Excel workbook" }; // .xlsx (zip) / .xls and protected .xlsx (OLE)
  const url = await put(baseName(path), bytes, `Costing of docket ${row.docketNumber}. Office share: ${path}`);
  await db.query(`UPDATE "SmartsheetTender" SET "attachmentUrl" = $2, "lastSyncedAt" = now(), "updatedAt" = now() WHERE id = $1 AND ${WANTS_FILE}`, [id, url]);
  return { ok: true, url };
}
