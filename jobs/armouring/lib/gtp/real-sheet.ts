// The Real GTPs (user, 15-Dec-26): the Smartsheet list was wrong, so they now come from the sheet "GTP vs Docket Map"
// (Docket, …, "Drive GTP file", "Drive link"), matched to our dockets by docket number. Only rows with a Drive link count.
// The files sit in a Drive folder shared with the app's service account (TENDER_GOOGLE_CLIENT_EMAIL), which reads them.
// gtp_smartsheet_file keeps the list: id = the Drive file id (the table name is the old app's).
import { google } from "googleapis";
import { inTransaction, type Db } from "../tender/sql.ts";

export const REAL_GTP_SHEET = process.env.GTP_REAL_SHEET_ID || "1dKcyG5iacaw0SqTgid4PRDnxuNQzXSQGcZVH39lKw18";
export const isDriveId = (id: string) => /^[A-Za-z0-9_-]{20,}$/.test(id);
export const driveIdOf = (link: string) => link.match(/(?:drive|docs)\.google\.com\/.*?(?:\/d\/|[?&]id=)([A-Za-z0-9_-]{20,})/)?.[1] ?? null;
/** "ENQ-22391-25-26", "22391" -> "22391": the docket's own number. */
export const docketNo = (s: unknown) => String(s ?? "").match(/(?:^|ENQ-?)\s*(\d{3,})/i)?.[1] ?? "";

export type RealGtp = { docket: string; name: string; driveId: string };

/** The sheet's rows (header row first) as Real GTPs: by header name, so a moved column still reads. */
export function realGtpsOf(values: unknown[][]): RealGtp[] {
  const [head = [], ...rows] = values;
  const col = (re: RegExp) => head.findIndex((h) => re.test(String(h ?? "").trim()));
  const d = col(/^docket/i), n = col(/^drive gtp file/i), l = col(/^drive link/i);
  if (d < 0 || l < 0) throw new Error("The GTP sheet has no Docket or Drive link column");
  return rows.flatMap((r) => {
    const docket = docketNo(r[d]);
    const driveId = driveIdOf(String(r[l] ?? ""));
    return docket && driveId ? [{ docket, driveId, name: String(r[n] ?? "").trim() || `GTP ${docket}` }] : [];
  });
}

function auth(scope: string) {
  const email = process.env.TENDER_GOOGLE_CLIENT_EMAIL;
  const key = (process.env.TENDER_GOOGLE_PRIVATE_KEY ?? "").replace(/\\n/g, "\n").replace(/^"|"$/g, "");
  if (!email || !key) throw new Error("TENDER_GOOGLE_CLIENT_EMAIL / TENDER_GOOGLE_PRIVATE_KEY are not set");
  return new google.auth.JWT({ email, key, scopes: [scope] });
}

export async function readRealGtpSheet(): Promise<RealGtp[]> {
  const res = await google.sheets({ version: "v4", auth: auth("https://www.googleapis.com/auth/spreadsheets.readonly") }).spreadsheets.values.get({ spreadsheetId: REAL_GTP_SHEET, range: "A1:Z" });
  return realGtpsOf(res.data.values ?? []);
}

const driveMeta = async (id: string) => {
  const drive = google.drive({ version: "v3", auth: auth("https://www.googleapis.com/auth/drive.readonly") });
  const meta = await drive.files.get({ fileId: id, fields: "name,size", supportsAllDrives: true }).catch((e) => {
    // Drive answers "File not found" for a file that is not shared with the account.
    if (Number(e?.code ?? e?.status) === 404) throw new Error(`The app cannot open this file in Google Drive. Share it, or its folder, with ${process.env.TENDER_GOOGLE_CLIENT_EMAIL} (Viewer), then try again.`);
    throw e;
  });
  return { drive, meta };
};

/** The file's own name in Drive: its extension says how it is read. */
export const driveFileName = async (id: string) => (await driveMeta(id)).meta.data.name ?? "";

/** A Real GTP file's bytes from Drive; null when larger than `max`. */
export async function driveFileBytes(id: string, max: number): Promise<Uint8Array | null> {
  const { drive, meta } = await driveMeta(id);
  if (Number(meta.data.size ?? 0) > max) return null;
  const res = await drive.files.get({ fileId: id, alt: "media", supportsAllDrives: true }, { responseType: "arraybuffer" });
  return new Uint8Array(res.data as ArrayBuffer);
}

/** Clears the Real GTP list and the comparisons made with the old files, then lists the sheet's files under our dockets. */
export async function replaceRealGtpsFromSheet(db: Db, files: RealGtp[]): Promise<{ listed: number; unmatched: string[] }> {
  const dockets = (await db.query(`SELECT DISTINCT btrim("docketNumber") AS d FROM gtp_docket WHERE coalesce(btrim("docketNumber"), '') <> ''`)).rows as { d: string }[];
  const byNo = new Map(dockets.map((r) => [docketNo(r.d), r.d]));
  const data = files.flatMap((f) => (byNo.has(f.docket) ? [{ id: f.driveId, docketNumber: byNo.get(f.docket)!, name: f.name }] : []));
  await inTransaction(db, async () => {
    await db.query(`DELETE FROM gtp_smartsheet_file`);
    if ((await db.query(`SELECT to_regclass('gtp_compare') IS NOT NULL AS ok`)).rows[0]?.ok) await db.query(`DELETE FROM gtp_compare`);
    await db.query(
      `INSERT INTO gtp_smartsheet_file ("id", "docketNumber", "name") SELECT r."id", r."docketNumber", r."name" FROM json_to_recordset($1::json) AS r("id" text, "docketNumber" text, "name" text) ON CONFLICT ("id") DO NOTHING`,
      [JSON.stringify(data)],
    );
  });
  return { listed: data.length, unmatched: [...new Set(files.filter((f) => !byNo.has(f.docket)).map((f) => f.docket))] };
}
