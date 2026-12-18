// The LASERPOWER ENQUIRY terminal (office LAN, http://192.168.1.190:4173). Checked 09-Dec-26 with plain GETs:
// its pages load their data through Next.js server actions (POST) behind a NextAuth session (/api/auth/session is
// empty without a login), and it has no GET JSON API, so its 6,101 enquiry rows are NOT read here. Its own source is a
// Smartsheet sheet ("Smartsheet live"), which is being replaced by the office app with its database on the office server (Puja,
// 10-Dec-26): read-only access to that database (or a GET export from the terminal) is needed; no Smartsheet dependency.
// This file holds the docket number forms. Its pages are this app's own since the merge of 11-Dec-26: links in lib/flow/types.ts deskLinks.
import { text } from "./util.ts";

/**
 * A docket in any written form → "ENQ-20799" (the key without the financial-year suffix):
 * "ENQ-20799-25-26", "ENQ-20799", "ENQ 20418", "enq20418", or a bare "10773" (executive register).
 */
export function docketKey(v: unknown): string | null {
  const s = text(v)?.toUpperCase();
  if (!s) return null;
  const m = /^(?:ENQ[\s-]*)?(\d{4,6})(?:[\s-]+\d{2}[\s-]+\d{2})?$/.exec(s) ?? /\bENQ[\s-]*(\d{4,6})\b/.exec(s);
  return m ? `ENQ-${m[1]}` : null;
}
