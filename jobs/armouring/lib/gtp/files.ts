// The Excel files uploaded for a docket on the former GTP page: private Vercel Blob (BLOB_READ_WRITE_TOKEN), still read when its document is
// built. gtp_attachment.url holds the store pathname "gtp/<docket id>/<file>", or the old app's Drive link.
import { get } from "@vercel/blob";

/** "gtp/<docket id>/<file>.xlsx" -> its docket id; anything else (a Drive link, another folder of the store) -> null. */
export function parseGtpFilePath(pathname: string): { recordId: string } | null {
  const m = /^gtp\/([A-Za-z0-9_-]+)\/[^/]+\.xlsx?$/i.exec(pathname);
  return m ? { recordId: m[1] } : null;
}
export const isGtpFilePath = (url: string) => parseGtpFilePath(url) !== null;

export async function gtpFileBytes(pathname: string): Promise<Buffer> {
  const r = await get(pathname, { access: "private" });
  if (!r || r.statusCode !== 200) throw new Error("The file could not be read from the store.");
  return Buffer.from(await new Response(r.stream).arrayBuffer());
}

export async function gtpFileStream(pathname: string) {
  const r = await get(pathname, { access: "private" });
  return r && r.statusCode === 200 ? r : null;
}

