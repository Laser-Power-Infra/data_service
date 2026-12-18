// The enquiry's stored attachment ("SmartsheetTender"."attachmentUrl"), as laser-tender app/api/costing/download/route.ts:26-58
// reads it: a plain http(s) address (Drive, AppSheet), or "ENC1.<iv>.<tag>.<data>" – an encrypted path on the office file
// server (services/costingFileFinder.mjs:7,40,53), which only the office app can decrypt and read (LAN and its key).
// An office-server file is only named as such, not opened, until the nightly costing-files job (lib/tender/costing-files.ts)
// has put it in Google Drive and stored the Drive link in its place.

export const ON_OFFICE_SERVER = "On office file server";

/** What a page or an export may show of a stored attachment: never the encrypted path itself. */
export function shownAttachment(stored: string | null | undefined): string | null {
  const v = stored?.trim();
  if (!v) return null;
  return v.startsWith("ENC1.") ? ON_OFFICE_SERVER : v;
}
