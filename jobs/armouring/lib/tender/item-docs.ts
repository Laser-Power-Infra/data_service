// GTP, CSD and drum drawing (DD) per item line (Puja, 15-Dec-26).
// A document is made only when the line needs it (the line's own "required" column, else the docket's GTP / CSD / DD requirement),
// and only when someone clicks. A GTP click starts AUTO GTP for that one ERP item; the run's own status is the line's status.
// CSD: drawn in the app from the line's fields (lib/tender/csd.ts). Drum drawings have no generator yet: a click is recorded as NOT BUILT.
import type { Db } from './sql.ts';
import type { ErpItem } from '../gtp/auto/sources.ts';
import { splitNameCode, parseItem } from '../gtp/auto/parse-item.ts';
import { startAutoRun, type AutoJob, type GtpUser } from '../gtp/desk.ts';
import { conductorCsd, csdSpec, csdSvg, CSD_FIELDS, type CsdInputs } from './csd.ts';
import { conductorStrands } from './conductor.ts';
import { assessLayers, specValues } from './costing/spec-consumption.ts';
import { chooseDrum, drumGa, drumKey, drumMasters, drumSvg } from './drum-drawing.ts';

import { bestTypeTest, firstChoiceLab, istToday, standardCsd } from './standard/index.ts';
import { LEDGER_TILL } from './standard/type-test-validity.ts';
import { csdKeys, findSaved, saveDrawing, type Keys, type Saved } from './drawing-library.ts';
import { COLS, isRequired, isRequiredKind, type DocKind } from './item-docs-rules.ts';
import { requiredSql } from './item-docs-rules.ts';
export { DOC_KINDS, isRequired, isRequiredKind, requiredSql, type DocKind } from './item-docs-rules.ts';

export type Fail = { ok: false; status: number; error: string };
export type ItemDocResult = { ok: true; kind: DocKind; status: 'GENERATING' | 'GENERATED' | 'NOT BUILT' | 'FAILED'; note: string; job: AutoJob | null; documentId: string; /** the drawing's copy in the library, to be put in Drive */ savedId?: string };

type Line = { id: string; docket_no: string; propose_erp_item?: string | null; party_item_name?: string | null; std_length?: string | null };

/** A line's CSD before it is drawn: its fields, its stranding when it is a bare conductor, and its library keys. */
async function csdPlan(db: Db, line: Line, typed: CsdInputs) {
  const { name, code } = splitNameCode(String(line.propose_erp_item ?? line.party_item_name ?? ''));
  // a bare conductor (ACSR / AAAC / AAC) is drawn wire by wire: stranding from the spec / GTP, the ERP name or IS 398 (16-Dec-26)
  const strands = conductorStrands(name, (await specValues(db, line.docket_no, code, line.id)).get('stranding')?.value);
  const spec = csdSpec(name, typed);
  const render = (head: { docket: string; party?: string }, format: 'dimensioned' | 'pictorial') => {
    const title = { ...head, item: name, code, date: new Date().toISOString().slice(0, 10) };
    return strands ? conductorCsd(strands, title, format) : csdSvg(spec, title, format);
  };
  return { name, code, render, keys: csdKeys(spec, strands, render({ docket: '' }, 'dimensioned').complete) };
}

/** A line's drum drawing before it is drawn: the cable's OD, the length per drum, the drum; or why it cannot be made. */
async function ddPlan(db: Db, line: Line) {
  const { name, code } = splitNameCode(String(line.propose_erp_item ?? line.party_item_name ?? ''));
  const sv = await specValues(db, line.docket_no, code, line.id);
  // a bare conductor's OD from its stranding (IS 398 where the name has none); a cable's from its layers (16-Dec-26)
  const strands = conductorStrands(name, sv.get('stranding')?.value);
  const a = strands ? { od: strands.od, missing: [] as string[] } : assessLayers(name, sv);
  const std = (await db.query(`SELECT data->>'DRUM CODE' AS drum, data->>'STD LENGTH' AS len FROM sheet_snapshot WHERE sheet_key = 'CIRCULARS' AND tab_name = 'STD DRUM MAP' AND upper(btrim(data->>'ITEM CODE')) = upper($1) LIMIT 1`, [code])).rows[0];
  // length per drum: the line, the item's STD DRUM MAP row, else the spec / GTP drum length (km taken as such when under 10)
  const specLen = Number(String(sv.get('drum_length')?.value ?? '').match(/\d+(?:\.\d+)?/)?.[0] ?? 0);
  const lengthM = Number(String(line.std_length ?? '').replace(/[^\d.]/g, '')) || Number(String(std?.len ?? '').replace(/[^\d.]/g, '')) || (specLen && specLen < 10 ? specLen * 1000 : specLen) || 0;
  const fixed = sv.get('drum')?.source.includes('TENDER') ? sv.get('drum')!.value : undefined;
  if (!a.od) return { error: `drum drawing not made: ${strands === null && parseItem(name).type === 'conductor' ? 'conductor stranding not in the spec, the ERP name or the IS 398 table' : `cable OD unknown - ${a.missing.join(', ')}`}` };
  if (!lengthM) return { error: 'drum drawing not made: no length per drum (line standard length or STD DRUM MAP)' };
  const pick = chooseDrum(await drumMasters(db), a.od, lengthM, { fixed, standard: std?.drum ? String(std.drum).trim() : undefined });
  if (!pick.fit) return { error: `drum drawing not made: ${pick.note}` };
  const steel = /steel/i.test(`${fixed ?? ''} ${pick.fit.code} ${pick.fit.size}`) || /^SD/i.test(pick.fit.code);
  const key = drumKey(pick.fit, steel);
  const keys: Keys = { spec: csdKeys(csdSpec(name, {}), strands, false).spec, dims: `${pick.fit.code}|${key}|${a.od}|${lengthM}` };
  return { name, code, od: a.od, lengthM, fit: pick.fit, note: pick.note, steel, key, keys };
}

export type SavedForLine = Partial<Record<'CSD' | 'DD', Saved>> & { /** Laser's standard CSD of the line's item code (lib/tender/standard). */ standard?: { code: string; url: string }; /** The one valid type test of the line's item (user, 17-Dec-26). */ typeTest?: LineTypeTest };
export type LineTypeTest = { certNo: string; lab: string; till: string; /** null: only in the Type Test ledger, its report was not read. */ tests: string[] | null; url: string | null };
/** Items whose report was not read: the valid type test in the Type Test ledger, CPRI / ERDA first, then the one valid longest. */
async function ledgerTypeTests(db: Db, codes: string[], today: string): Promise<Map<string, LineTypeTest>> {
  const out = new Map<string, LineTypeTest>();
  if (!codes.length) return out;
  const { rows } = await db.query(`SELECT upper(btrim(data->>'ERP Code')) AS code, data->>'Test Certificate No' AS cert, data->>'Laboratory' AS lab, ${LEDGER_TILL} AS till
    FROM sheet_snapshot WHERE sheet_key = 'TYPE_TEST_LEDGER' AND tab_name = 'TTR JIST' AND upper(btrim(data->>'ERP Code')) = ANY($1::text[]) AND ${LEDGER_TILL} >= $2`, [codes, today]);
  rows.sort((a, b) => Number(firstChoiceLab(b.lab ?? '')) - Number(firstChoiceLab(a.lab ?? '')) || String(b.till).localeCompare(String(a.till)));
  for (const r of rows) if (!out.has(r.code)) out.set(r.code, { certNo: r.cert?.split(/[\\/]+(?=[^\\/]*\.pdf$)/i).pop()?.replace(/\.pdf$/i, '') ?? '(no number)', lab: r.lab ?? '', till: r.till, tests: null, url: null });
  return out;
}
/** The saved drawings that fit each line of a docket that needs one (user, 16-Dec-26), by line id. Nothing is written. */
export async function savedForDocket(db: Db, docket: string): Promise<Record<string, SavedForLine>> {
  const anySaved = (await db.query('SELECT 1 FROM drawing_library LIMIT 1')).rows.length > 0;
  const lines = (await db.query(
    `SELECT i.id::text, i.docket_no, i.propose_erp_item, i.party_item_name, i.std_length::text AS std_length, (${requiredSql('CSD')}) AS csd, (${requiredSql('DD')}) AS dd,
            (SELECT x.inputs FROM item_document x WHERE x.item_id = i.id AND x.kind = 'CSD' AND x.inputs IS NOT NULL ORDER BY x.id DESC LIMIT 1) AS typed
       FROM enquiry_item i JOIN enquiry e ON e.docket_no = i.docket_no WHERE i.docket_no = $1 AND i.deleted_at IS NULL AND e.deleted_at IS NULL ORDER BY i.id`, [docket])).rows;
  const today = istToday(), ledger = await ledgerTypeTests(db, lines.map((l) => splitNameCode(String(l.propose_erp_item ?? '')).code.toUpperCase()).filter(Boolean), today);
  const out: Record<string, SavedForLine> = {};
  for (const l of lines) {
    const own: SavedForLine = {}, code = splitNameCode(String(l.propose_erp_item ?? '')).code.toUpperCase();
    // shown on every line of the item, whether or not a document is required (user, 17-Dec-26)
    const std = standardCsd(code), t = bestTypeTest(code, today);
    if (std) own.standard = { code: std.code, url: std.url };
    if (t) own.typeTest = { certNo: t.certNo ?? 'Report', lab: t.lab, till: t.till, tests: t.tests.map((x) => x.name), url: t.url };
    else own.typeTest = ledger.get(code);
    if (l.csd) {
      const p = await csdPlan(db, l, l.typed ?? {});
      if (anySaved) own.CSD = (await findSaved(db, 'CSD', p.code, p.keys)) ?? undefined;
    }
    if (l.dd && anySaved) { const p = await ddPlan(db, l); if (!('error' in p)) own.DD = (await findSaved(db, 'DD', p.code, p.keys)) ?? undefined; }
    if (Object.values(own).some(Boolean)) out[l.id] = own;
  }
  return out;
}

/** One click on a line: checks the need, then starts the GTP for that item (or records that the CSD / DD generator is not built). */
export async function requestItemDocument(db: Db, user: GtpUser, itemId: unknown, kind: unknown, inputs?: unknown): Promise<ItemDocResult | Fail> {
  if (!user?.email) return { ok: false, status: 401, error: 'Sign in first' };
  if (kind !== 'GTP' && kind !== 'CSD' && kind !== 'DD') return { ok: false, status: 400, error: 'Unknown document kind' };
  if (itemId == null || !/^\d+$/.test(String(itemId))) return { ok: false, status: 400, error: 'Missing item line' };
  const c = COLS[kind];
  const line = (await db.query(
    `SELECT i.id::text, i.docket_no, i.propose_erp_item, i.party_item_name, i.conductor, i.armouring, i.voltage_grade, i.std_length::text AS std_length,
            i.qty::text AS qty, i.unit, i.${c.line} AS line_req, e.${c.docket} AS docket_req, i.gtp_required AS gtp_line, e.gtp_requirement AS gtp_docket, e.master, e.utility, e.party_name
       FROM enquiry_item i JOIN enquiry e ON e.docket_no = i.docket_no
      WHERE i.id::text = $1 AND i.deleted_at IS NULL AND e.deleted_at IS NULL`, [String(itemId)])).rows[0];
  if (!line) return { ok: false, status: 404, error: 'Item line not found' };
  if (!isRequiredKind(kind, { line: line.line_req, docket: line.docket_req }, { line: line.gtp_line, docket: line.gtp_docket }))
    return { ok: false, status: 409, error: `${c.label} is not required for this line. Set "${c.label} required" on the line (or the docket) first.` };

  const record = (status: string, note: string) => db.query(
    `INSERT INTO item_document (item_id, docket_no, kind, status, note, requested_by) VALUES ($1::bigint,$2,$3,$4,$5,$6) RETURNING id::text`,
    [line.id, line.docket_no, kind, status, note, user.email]).then(r => String(r.rows[0].id));

  if (kind === 'CSD') {
    // typed fields: only the known ones, short text; kept so the next click starts from them
    const typed: CsdInputs = {};
    for (const [k] of CSD_FIELDS) { const v = (inputs as Record<string, unknown> | undefined)?.[k]; if (typeof v === 'string' && v.trim()) typed[k] = v.trim().slice(0, 80); }
    const p = await csdPlan(db, line, typed);
    const head = { docket: line.docket_no, party: line.party_name ?? undefined };
    const draw = p.render(head, 'dimensioned'), picture = p.render(head, 'pictorial');
    const note = draw.complete ? 'CSD drawn: check the values and their sources' : `CSD drawn, incomplete: fill ${draw.missing.join(', ')}`;
    const id = (await db.query(
      `INSERT INTO item_document (item_id, docket_no, kind, status, note, requested_by, inputs, content, file_name) VALUES ($1::bigint,$2,'CSD','GENERATED',$3,$4,$5::jsonb,$6,$7) RETURNING id::text`,
      [line.id, line.docket_no, note, user.email, JSON.stringify(typed), JSON.stringify({ dimensioned: draw.svg, pictorial: picture.svg }), `CSD - ${line.docket_no} - ${p.name}`.slice(0, 200)])).rows[0].id;
    const savedId = await saveDrawing(db, { kind: 'CSD', code: p.code, name: p.name, docket: line.docket_no, keys: p.keys, withDims: draw.complete ? draw.svg : null, withoutDims: picture.svg });
    return { ok: true, kind, status: 'GENERATED', note, job: null, documentId: String(id), savedId };
  }
  if (kind === 'DD') {
    // Drum drawing (16-Dec-26): the cable's OD from the spec (IS tables where the spec is silent), the length per drum, the drum
    // fixed by the tender or the standard / smallest drum that holds it (DRUM_CAPACITY_STANDARD).
    const p = await ddPlan(db, line);
    if ('error' in p) return { ok: true, kind, status: 'FAILED', note: p.error!, job: null, documentId: await record('FAILED', p.error!) };
    // the drum size's GA, made once and reused (Puja, 16-Dec-26)
    let tpl: string | undefined = (await db.query(`SELECT content FROM drum_ga_template WHERE drum_key = $1`, [p.key])).rows[0]?.content;
    if (!tpl) {
      tpl = drumGa(p.fit, p.steel);
      await db.query(`INSERT INTO drum_ga_template (drum_key, drum_code, content, first_docket) VALUES ($1,$2,$3,$4) ON CONFLICT (drum_key) DO NOTHING`, [p.key, p.fit.code, tpl, line.docket_no]);
    }
    const note = `drum drawing: ${p.note}`;
    const content = drumSvg(p.fit, { docket: line.docket_no, item: p.name, code: p.code, od: p.od, lengthM: p.lengthM, note: p.note, date: new Date().toISOString().slice(0, 10), steel: p.steel }, tpl);
    const id = (await db.query(
      `INSERT INTO item_document (item_id, docket_no, kind, status, note, requested_by, content, file_name) VALUES ($1::bigint,$2,'DD','GENERATED',$3,$4,$5,$6) RETURNING id::text`,
      [line.id, line.docket_no, note, user.email, content, `Drum drawing - ${line.docket_no} - ${p.name}`.slice(0, 200)])).rows[0].id;
    const savedId = await saveDrawing(db, { kind: 'DD', code: p.code, name: p.name, docket: line.docket_no, keys: p.keys, withDims: content, withoutDims: null });
    return { ok: true, kind, status: 'GENERATED', note, job: null, documentId: String(id), savedId };
  }
  if (kind !== 'GTP') {
    const note = `${c.label} generator is not built in the app yet: request recorded`;
    return { ok: true, kind, status: 'NOT BUILT', note, job: null, documentId: await record('NOT BUILT', note) };
  }

  const { code } = splitNameCode(String(line.propose_erp_item ?? ''));
  if (!code) return { ok: false, status: 409, error: 'No ERP item proposed on this line yet: the GTP needs the ERP item' };
  const started = await startGtp(db, user, line as GtpDocket, [{ id: line.id, code }]);
  return started.ok ? { ok: true, kind, status: 'GENERATING', note: started.note, job: started.job, documentId: started.documentIds[0] } : started;
}

type GtpDocket = { docket_no: string; utility: string | null; party_name: string | null; master: string };
type GtpStarted = { ok: true; note: string; job: AutoJob; documentIds: string[]; itemIds: string[] };

/** The GTP of every line of a docket that needs one, in one run (user, 16-Dec-26: Generate on the docket's own row). */
export async function requestDocketGtp(db: Db, user: GtpUser, docket: unknown): Promise<GtpStarted | Fail> {
  if (!user?.email) return { ok: false, status: 401, error: 'Sign in first' };
  const rows = (await db.query(
    `SELECT i.id::text, i.docket_no, i.propose_erp_item, i.gtp_required AS line_req, e.gtp_requirement AS docket_req, e.master, e.utility, e.party_name
       FROM enquiry_item i JOIN enquiry e ON e.docket_no = i.docket_no
      WHERE i.docket_no = $1 AND i.deleted_at IS NULL AND e.deleted_at IS NULL ORDER BY i.id`, [String(docket ?? '')])).rows;
  const need = rows.filter(r => isRequired(r.line_req, r.docket_req));
  if (!need.length) return { ok: false, status: 409, error: 'No line of this docket needs a GTP' };
  const lines = need.map(r => ({ id: String(r.id), code: splitNameCode(String(r.propose_erp_item ?? '')).code })).filter(l => l.code);
  if (!lines.length) return { ok: false, status: 409, error: 'No ERP item proposed on this docket yet: the GTP needs the ERP item' };
  const started = await startGtp(db, user, need[0], lines);
  return started.ok && lines.length < need.length ? { ...started, note: `${started.note}; ${need.length - lines.length} lines have no ERP item yet` } : started;
}

async function startGtp(db: Db, user: GtpUser, line: GtpDocket, lines: { id: string; code: string }[]): Promise<GtpStarted | Fail> {
  const codes = [...new Set(lines.map(l => l.code))];
  // the GTP tool's record of the docket; an app docket gets one on its first GTP
  let recordId: string | undefined = (await db.query(`SELECT "id" FROM gtp_docket WHERE "docketNumber" = $1 ORDER BY "createdAt" LIMIT 1`, [line.docket_no])).rows[0]?.id;
  if (!recordId) recordId = (await db.query(
    `INSERT INTO gtp_docket ("id", "docketNumber", "utility", "partyName", "createdAt", "updatedAt") VALUES (gen_random_uuid()::text, $1, $2, $3, now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC') RETURNING "id"`,
    [line.docket_no, line.utility ?? null, line.party_name ?? null])).rows[0].id;

  // App dockets are not in a Smartsheet item list: their lines go to the run from here.
  const items: ErpItem[] | undefined = line.master === 'dashboard' ? (await db.query(
    `SELECT id::text, propose_erp_item, party_item_name, conductor, armouring, voltage_grade, std_length::text AS std_length, qty::text AS qty, unit, duplicate_item
       FROM enquiry_item WHERE docket_no = $1 AND deleted_at IS NULL ORDER BY id`, [line.docket_no])).rows.map(r => {
    const s = splitNameCode(String(r.propose_erp_item ?? ''));
    const dup = r.duplicate_item && !/^(false|no|0)$/i.test(String(r.duplicate_item));
    return { ref: `app line ${r.id}`, partyItemName: r.party_item_name ?? '', erpName: s.name, erpCode: s.code, conductor: r.conductor ?? '', armouring: r.armouring ?? '',
      voltage: r.voltage_grade ?? '', stdLength: r.std_length ?? '', qty: r.qty ?? '', unit: r.unit ?? '',
      ...(dup ? { skipped: 'Marked DUPLICATE ITEM' } : !s.name ? { skipped: 'No ERP item proposed' } : {}) };
  }) : undefined;

  const started = await startAutoRun(db, user, recordId, { items, onlyCodes: codes });
  if (!started.ok) return started;
  if (!started.job) return { ok: false, status: 409, error: 'An AUTO GTP run of this docket is already running: wait for it to finish, then click again' };
  const note = `AUTO GTP started for ${codes.length > 3 ? `${codes.length} items` : codes.join(', ')}`;
  const made = (await db.query(
    `INSERT INTO item_document (item_id, docket_no, kind, status, gtp_record_id, gtp_run_id, note, requested_by)
     SELECT x::bigint, $2, 'GTP', 'GENERATING', $3, $4, $5, $6 FROM unnest($1::text[]) WITH ORDINALITY u(x, n) ORDER BY n RETURNING id::text`,
    [lines.map(l => l.id), line.docket_no, started.job.recordId, started.run.id, note, user!.email])).rows;
  return { ok: true, note, job: started.job, documentIds: made.map(r => String(r.id)), itemIds: lines.map(l => l.id) };
}
