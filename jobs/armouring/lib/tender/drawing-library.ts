// The saved CSDs and drum drawings (user, 16-Dec-26): a drawing made once is kept, also as a PDF in Google Drive, and selected again for
// a later line with the same item code or the same specification. Dimensions match too: the drawing with dimensions; else the CSD
// without dimensions. A drum drawing is all dimensions, so it is selected only when they match.
// The table holds the drawing itself, so the reuse works whether or not Drive is set up.
import type { Db } from "./sql.ts";
import { CSD_FIELDS, csdPage, type CsdSpec } from "./csd.ts";
import type { Strands } from "./conductor.ts";

export type SavedKind = "CSD" | "DD";
export type Keys = { spec: string; dims: string };

const norm = (v: string) => v.toUpperCase().replace(/[^A-Z0-9.]+/g, "").replace(/(\d+\.\d*?)0+(?=\D|$)/g, "$1").replace(/\.(?=\D|$)/g, "");
const isDimension = (k: string) => /Thk|Dia|Screen$/.test(k) || k === "armour";

/** A drawing's specification (what it is made of) and its dimensions, as text to compare. `complete`: no dimension is blank. */
export function csdKeys(spec: CsdSpec, strands: Strands | null, complete: boolean): Keys {
  if (strands) return { spec: `${strands.kind}|${strands.alN}/${strands.stN}|${spec.size.value && norm(spec.size.value)}`, dims: `${strands.alD}/${strands.stD}` };
  // without cores, size and conductor the specification is not known, so it must not match another unknown one
  const known = spec.cores.value && spec.size.value && spec.conductor.value;
  const armour = !spec.armour.value ? "?" : /none/i.test(spec.armour.value) ? "none" : /wire/i.test(spec.armour.value) ? "wire" : "strip";
  const materials = CSD_FIELDS.filter(([k]) => !isDimension(k)).map(([k]) => norm(spec[k].value));
  return {
    spec: known ? [...materials, armour, spec.metalScreen.value ? "screened" : ""].join("|") : "",
    dims: complete ? CSD_FIELDS.filter(([k]) => isDimension(k)).map(([k]) => norm(spec[k].value)).join("|") : "",
  };
}

export type Saved = { id: string; exact: boolean; docket: string; withUrl: string | null; withoutUrl: string | null };

/** The saved drawing for a line: same dimensions first, then the same item code, then the same specification. */
export async function findSaved(db: Db, kind: SavedKind, code: string, keys: Keys): Promise<Saved | null> {
  const r = (await db.query(
    `SELECT id::text, (dims_key <> '' AND dims_key = $4) AS exact, first_docket AS docket, with_dimensions_url AS "withUrl", without_dimensions_url AS "withoutUrl"
       FROM drawing_library
      WHERE kind = $1 AND ((item_code <> '' AND item_code = $2) OR (spec_key <> '' AND spec_key = $3))
        AND (kind = 'CSD' OR (dims_key <> '' AND dims_key = $4))
      ORDER BY (dims_key <> '' AND dims_key = $4) DESC, (item_code = $2) DESC, id DESC LIMIT 1`, [kind, code.toUpperCase(), keys.spec, keys.dims])).rows[0];
  return r ?? null;
}

/** The copy that is kept: the docket and party line is taken out, so a reused file never names another client. */
const neutral = (svg: string) => svg.replace(/<p class="draftnote">[\s\S]*?<\/p>/g, '<p class="draftnote">DRAFT for technical review.</p>');

/** Keeps a drawing once per item, specification and dimensions; gives its id. `withDims` null: the drawing is incomplete. */
export async function saveDrawing(db: Db, d: { kind: SavedKind; code: string; name: string; docket: string; keys: Keys; withDims: string | null; withoutDims: string | null }): Promise<string> {
  const key = [d.kind, d.code.toUpperCase(), d.keys.spec, d.keys.dims];
  await db.query(
    `INSERT INTO drawing_library (kind, item_code, spec_key, dims_key, item_name, first_docket, with_dimensions, without_dimensions)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (kind, item_code, spec_key, dims_key) DO NOTHING`,
    [...key, d.name, d.docket, d.withDims && neutral(d.withDims), d.withoutDims && neutral(d.withoutDims)]);
  return (await db.query(`SELECT id::text FROM drawing_library WHERE kind = $1 AND item_code = $2 AND spec_key = $3 AND dims_key = $4`, key)).rows[0].id;
}

/** Puts the PDFs a saved drawing does not have in Drive yet there, and keeps their links; a failure is kept as the reason and tried again next time. */
export async function uploadSaved(db: Db, id: string, pdf: (html: string) => Promise<Uint8Array>, put: (name: string, bytes: Buffer) => Promise<string>): Promise<void> {
  const r = (await db.query(`SELECT * FROM drawing_library WHERE id::text = $1`, [id])).rows[0];
  if (!r) return;
  const base = `${r.kind === "CSD" ? "CSD" : "Drum drawing"} - ${r.item_code || "no code"} - ${r.item_name}`.replace(/[\\/:*?"<>|]+/g, " ").slice(0, 160);
  try {
    for (const [col, words] of [["with_dimensions", "with dimensions"], ["without_dimensions", "without dimensions"]] as const) {
      if (!r[col] || r[`${col}_url`]) continue;
      const name = `${base}${r.kind === "CSD" ? ` (${words})` : ""} #${id}.pdf`;
      const url = await put(name, Buffer.from(await pdf(csdPage(r[col], name))));
      await db.query(`UPDATE drawing_library SET ${col}_url = $2 WHERE id::text = $1`, [id, url]);
    }
    await db.query(`UPDATE drawing_library SET drive_error = NULL WHERE id::text = $1`, [id]);
  } catch (e) {
    console.error("[DrawingLibrary] Drive:", e);
    await db.query(`UPDATE drawing_library SET drive_error = $2 WHERE id::text = $1`, [id, (e instanceof Error ? e.message : String(e)).slice(0, 500)]);
  }
}
