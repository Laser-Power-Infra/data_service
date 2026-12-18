// GTP value-source rule, step 1b (Puja, 17-Dec-26): what this docket's spec leaves open is taken from the spec of another docket of the
// SAME utility, for the same ERP item. Only values that docket's own tender fixed (sourceType TENDER): never its IS, master or borrowed ones.
import type { Db } from "../../tender/sql.ts";
import type { UtilityValue } from "./draft.ts";

/** By ERP code, then parameter. The newest docket's value is taken; a different one in an older docket is named in `other`. */
export async function utilitySpecs(db: Db, docketNo: string, utility: string): Promise<Record<string, Record<string, UtilityValue>>> {
  const out: Record<string, Record<string, UtilityValue>> = {};
  if (!utility.trim()) return out;
  const { rows } = await db.query(
    `SELECT DISTINCT ON (d."id") d."docketNumber" AS docket, r."result"->'items' AS items, r."createdAt" AS at
       FROM gtp_auto_run r JOIN gtp_docket d ON d."id" = r."recordId"
      WHERE r."status" = 'done' AND d."docketNumber" <> $1 AND lower(btrim(d."utility")) = lower(btrim($2))
      ORDER BY d."id", r."createdAt" DESC`, [docketNo, utility]);
  for (const d of rows.sort((a, b) => +new Date(b.at) - +new Date(a.at)).slice(0, 40)) {
    const items = typeof d.items === "string" ? JSON.parse(d.items) : d.items;
    for (const item of Array.isArray(items) ? items : []) {
      const code = String(item?.erpCode ?? "").trim().toUpperCase();
      if (!code) continue;
      for (const v of item.values ?? []) {
        if (!v?.value || !v.param || v.sourceType !== "TENDER") continue;
        const have = (out[code] ??= {})[v.param];
        if (!have) out[code][v.param] = { value: String(v.value), docket: d.docket, ref: String(v.sourceRef ?? "") };
        else if (!have.other && have.docket !== d.docket && have.value.trim().toLowerCase() !== String(v.value).trim().toLowerCase()) have.other = `${d.docket}: ${v.value}`;
      }
    }
  }
  return out;
}
