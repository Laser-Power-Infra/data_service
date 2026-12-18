import { Prisma } from "../generated/prisma/client.ts";
import type { SqlTableDef } from "./defs.ts";

// The Contacts page (/contacts): master_contact, filled by `npm run import:contacts`. People's phone numbers: only readers given the
// Contacts page on /dev/access (lib/access/pages.ts).
export const CONTACT_TABLES = {
  "master-contacts": {
    name: "master-contacts",
    title: "Contacts",
    source: () => Prisma.sql`(
      SELECT party_company AS "party", contact_name AS "contact", '+' || whatsapp_no AS "whatsappNo",
             CASE relation WHEN 'LASER' THEN 'Laser' WHEN 'OTHER' THEN 'Others' ELSE relation END AS "relation", match_status AS "match"
      FROM master_contact) t`,
    columns: [
      { key: "party", label: "Party / company", kind: "text" },
      { key: "contact", label: "Contact (as saved in WhatsApp)", kind: "text" },
      { key: "whatsappNo", label: "WhatsApp no.", kind: "text", format: "phone" },
      { key: "relation", label: "Relation", kind: "text" },
      { key: "match", label: "Match status", kind: "text", tones: { Confirmed: "good", Likely: "neutral", Verify: "warning" } },
    ],
    defaultOrder: Prisma.sql`"party" ASC NULLS LAST`,
    defaultSort: { key: "party", dir: "asc" },
    tiebreak: Prisma.sql`"whatsappNo" ASC`,
    defaultSize: 25,
    roles: [],
  },
} satisfies Record<string, SqlTableDef>;
