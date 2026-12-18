// Auto item proposal (Puja, 15-Dec-26): the app proposes the ERP item of every line of an app docket in the same run that
// creates the docket, then the draft costing follows. No approval step in between; every proposal says how it was made.
// Rules (LASER costing project): never "party item not clear"; evidence in this order: same utility's history, same party's
// history, any history of the same item text, then the item's own description (cores x size, voltage, conductor, armour,
// insulation, conductor code name) matched against the ERP item list, items with a BOM in MASTER BOM ACTUAL first.
// A line already proposed, or marked STOP, is left alone. No match: the line stays blank with a remark (No ERP code list).
import type { Db } from './sql.ts';
import { updateItem } from './enquiry-write.ts';

export const PROPOSE_ACTOR = 'item-propose';
const key = (s: string | null | undefined) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const HISTORY_OK = `nullif(btrim(i.propose_erp_item), '') IS NOT NULL AND i.propose_erp_item LIKE '%@%' AND i.propose_erp_item NOT ILIKE '%NO ERP%'`;

const CODE_NAMES = ['PANTHER', 'RABBIT', 'DOG', 'ZEBRA', 'MOOSE', 'RACCOON', 'RACOON', 'COYOTE', 'WEASEL', 'SQUIRREL', 'TARANTULA', 'TARANTULLA',
  'WOLF', 'LYNX', 'GOAT', 'DEER', 'KUNDAH', 'BERSIMIS', 'ANT', 'GNAT', 'FLY', 'WASP', 'MINK', 'FERRET', 'GOPHER', 'OTTER', 'CAT', 'HARE', 'BEAR'];

export interface Attrs { cores?: string; size?: string; kv?: string; cu?: boolean; arm?: 'arm' | 'unarm'; armType?: 'strip' | 'wire'; ins?: 'XLPE' | 'PVC';
  family?: 'ACSR' | 'AAAC' | 'AAC' | 'CC'; al59?: boolean; code?: string }

/** What the description says, in the terms the ERP item names use. */
export function attrs(text: string): Attrs {
  const t = ` ${String(text ?? '').toUpperCase().replace(/×/g, 'X')} `;
  const a: Attrs = {};
  const m = t.match(/(\d+(?:\.5)?)\s*(?:C|CORE|CR)\b\s*(?:X|\*)?\s*(\d+(?:\.\d+)?)/) || t.match(/(\d+(?:\.5)?)\s*X\s*(\d+(?:\.\d+)?)\s*(?:SQ|MM|SQMM)/);
  if (m) { a.cores = String(Number(m[1])); a.size = String(Number(m[2])); }
  else { const s = t.match(/(\d+(?:\.\d+)?)\s*(?:SQ\.?\s*MM|SQMM|MM2|SQR\s*MM|SQ\.? ?MM\.?)/); if (s) a.size = String(Number(s[1])); }
  const kv = t.match(/(\d+(?:\.\d+)?)\s*(?:\/\s*\d+(?:\.\d+)?\s*)?K\.?V/); if (kv) { const v = kv[0].match(/\/\s*(\d+(?:\.\d+)?)/); a.kv = String(Number(v ? v[1] : kv[1])); }
  if (/\bCU\b|COPPER|\bCU\//.test(t)) a.cu = true;
  if (/UN-?ARM|UNARD|UN ARM|UNARMOURED|UNARMORED/.test(t)) a.arm = 'unarm'; else if (/\bARM|ARMOU?RED|\bARD\b|A2XWY|A2XFY/.test(t)) a.arm = 'arm';
  if (/STRIP|A2XFY/.test(t)) a.armType = 'strip'; else if (/WIRE|A2XWY/.test(t)) a.armType = 'wire';
  if (/XLPE|A2X|\b2X/.test(t)) a.ins = 'XLPE'; else if (/PVC|\bAYY|\bYY\b/.test(t)) a.ins = 'PVC';
  if (/COVER(ED)?\s*CONDUCTOR|\bCC\b|INSULATED CONDUCTOR/.test(t)) a.family = 'CC';
  else if (/ACSR/.test(t)) a.family = 'ACSR'; else if (/AAAC|AAA\b|ALL ALUMINIUM ALLOY/.test(t)) a.family = 'AAAC'; else if (/\bAAC\b/.test(t)) a.family = 'AAC';
  if (/AL-?59/.test(t)) a.al59 = true;
  const c = CODE_NAMES.find(n => new RegExp(`\\b${n}\\b`).test(t)); if (c) a.code = c.replace('RACOON', 'RACCOON').replace('TARANTULLA', 'TARANTULA');
  return a;
}

/** Score of an ERP item for a description; null = a hard mismatch. */
export function score(want: Attrs, label: string): number | null {
  const have = attrs(label.split('@')[0]);
  let s = 0;
  const conductor = !!want.family || !!want.code;
  if (conductor) {
    if (want.family && have.family !== want.family) return null;
    if (want.code) { if (have.code !== want.code) return null; s += 6; }
    if (want.al59 && !have.al59) return null;
    if (want.family === 'CC' && want.al59 === undefined && have.al59) s -= 0.5; // plain request: prefer the plain item, AL-59 still allowed
  } else if (have.family) return null;
  if (want.size) { if (have.size !== want.size) return null; s += 4; }
  if (want.cores) { if (have.cores !== want.cores) return null; s += 4; }
  if (want.kv) { if (have.kv && have.kv !== want.kv) return null; s += have.kv ? 3 : 0; }
  else if (have.kv && have.kv !== '1.1' && !conductor) s -= 2;                       // no voltage stated: LT is the normal case
  if (want.cu !== undefined || have.cu) { if (!!want.cu !== !!have.cu) return null; s += 1; }
  if (want.arm) { if (have.arm && have.arm !== want.arm) return null; s += have.arm ? 2 : 0; }
  if (want.armType && have.armType) { if (have.armType !== want.armType) return null; s += 1; }
  if (want.ins && have.ins) { if (have.ins !== want.ins) return null; s += 1; }
  return s;
}

interface Line { id: string; party_item_name: string | null; propose_erp_item: string | null; item_list: string | null }

/** Propose the ERP item for every open line of one docket. Returns what was done per line. */
export async function proposeItems(db: Db, docketNo: string): Promise<{ id: string; item: string | null; how: string }[]> {
  const e = (await db.query(`SELECT utility, party_name FROM enquiry WHERE docket_no = $1`, [docketNo])).rows[0];
  if (!e) return [];
  const lines: Line[] = (await db.query(`SELECT id::text AS id, party_item_name, propose_erp_item, item_list FROM enquiry_item
      WHERE docket_no = $1 AND deleted_at IS NULL ORDER BY id`, [docketNo])).rows;
  let catalogue: { label: string; bom: boolean }[] | null = null;
  const out: { id: string; item: string | null; how: string }[] = [];
  for (const l of lines) {
    if (String(l.propose_erp_item ?? '').trim()) continue;                            // already proposed by a person or the sheet
    if (/STOP/i.test(String(l.item_list ?? ''))) continue;                            // the account holder stopped this line
    const name = key(l.party_item_name);
    if (!name) continue;
    let item: string | null = null, how = '';
    // 1-3. history: same utility, same party, then anywhere; most often used, newest first
    for (const [label, where, arg] of [
      ['same utility', `upper(btrim(coalesce(i.utility, x.utility, ''))) = upper(btrim($2))`, e.utility],
      ['same party', `upper(regexp_replace(coalesce(x.party_name, ''), '[^A-Za-z0-9]', '', 'g')) = $2`, key(e.party_name)],
      ['past enquiries', `$2::text IS NOT NULL`, ''],
    ] as const) {
      if (label !== 'past enquiries' && !String(arg ?? '').trim()) continue;
      const r = (await db.query(`SELECT i.propose_erp_item AS v, count(*) AS n, max(i.id) AS last
          FROM enquiry_item i JOIN enquiry x ON x.docket_no = i.docket_no AND x.deleted_at IS NULL
         WHERE i.deleted_at IS NULL AND i.docket_no <> $3 AND ${HISTORY_OK}
           AND upper(regexp_replace(coalesce(i.party_item_name, ''), '[^A-Za-z0-9]', '', 'g')) = $1 AND ${where}
         GROUP BY i.propose_erp_item ORDER BY count(*) DESC, max(i.id) DESC LIMIT 1`, [name, arg, docketNo])).rows[0];
      if (r) { item = r.v; how = `auto: ${label} – this item text was quoted as this ERP item ${r.n} time(s)`; break; }
    }
    // 4. the description against the ERP item list, items with a BOM first
    if (!item) {
      catalogue ??= (await db.query(`SELECT r.label, (b.code IS NOT NULL) AS bom FROM ref_erp_item r
          LEFT JOIN (SELECT DISTINCT upper(btrim(coalesce(data->>'FG Item', data->>'FG ITEM'))) AS code FROM sheet_snapshot
                      WHERE sheet_key = 'MASTER_BOM_ACTUAL' AND tab_name = 'NON CHAIN BOM') b ON b.code = upper(btrim(r.code))
         WHERE r.active`)).rows;
      const want = attrs(l.party_item_name ?? '');
      if (want.size || want.code) {
        const ranked = catalogue.map(c => ({ ...c, s: score(want, c.label) })).filter(c => c.s !== null)
          .sort((a, b) => (b.s! - a.s!) || (Number(b.bom) - Number(a.bom)) || a.label.localeCompare(b.label));
        if (ranked.length) {
          item = ranked[0].label;
          const close = ranked.filter(c => c.s === ranked[0].s).length;
          how = `auto: from the item description${ranked[0].bom ? ' (BOM in MASTER BOM ACTUAL)' : ' (no BOM in MASTER BOM ACTUAL)'}${close > 1 ? ` – ${close} items fit equally, check` : ''}`;
        }
      }
    }
    if (!item) how = 'auto: no ERP item matches the description – propose by hand or create the item';
    await updateItem(db, l.id, item ? { propose_erp_item: item, remarks_of_proposer: how } : { remarks_of_proposer: how }, PROPOSE_ACTOR);
    out.push({ id: l.id, item, how });
  }
  return out;
}

// ---------------------------------------------------------------- parallel run: why the two proposals differ
const FIELDS: [keyof Attrs, string, (v: unknown) => string][] = [
  ['family', 'conductor type', (v) => String(v)], ['code', 'conductor code name', (v) => String(v)], ['al59', 'AL-59', (v) => (v ? 'AL-59' : 'not AL-59')],
  ['cores', 'cores', (v) => `${v} core`], ['size', 'size', (v) => `${v} sq mm`], ['kv', 'voltage', (v) => `${v} kV`], ['cu', 'conductor metal', (v) => (v ? 'copper' : 'aluminium')],
  ['arm', 'armour', (v) => (v === 'arm' ? 'armoured' : 'unarmoured')], ['armType', 'armour type', (v) => String(v)], ['ins', 'insulation', (v) => String(v)],
];

/** Plain-words reason: what the app based its item on, where Smartsheet's item differs, which one the party's text supports,
 *  and how often each item was used before for the same text. */
export async function explainDifference(db: Db, partyText: string, appItem: string, ssItem: string, howApp: string | null, utility: string | null): Promise<string> {
  const want = attrs(partyText), a = attrs(appItem.split('@')[0]), s = attrs(ssItem.split('@')[0]);
  const parts: string[] = [`App: ${(howApp ?? '').replace(/^auto:\s*/, '') || 'proposed by a person'}.`];
  const diffs: string[] = [];
  for (const [k, label, fmt] of FIELDS) {
    const av = a[k], sv = s[k];
    if ((av ?? null) === (sv ?? null) || (k === 'cu' && !!av === !!sv)) continue;
    const wv = want[k];
    const said = wv === undefined || (k === 'cu' && !want.cu && !/\bAL\b|ALUMIN/i.test(partyText)) ? null : wv;
    const show = (v: unknown) => (v === undefined || v === null ? 'not stated' : fmt(v));
    const verdict = said === null ? `the party's text does not say – Smartsheet may have followed the utility's usual practice or the spec`
      : (said === av ? `the party's text says ${fmt(said)}, as the app` : said === sv ? `the party's text says ${fmt(said)}, as Smartsheet – the app should be corrected` : `the party's text says ${fmt(said)}, neither matches`);
    diffs.push(`${label}: app ${show(av)}, Smartsheet ${show(sv)} – ${verdict}`);
  }
  parts.push(diffs.length ? `Differs on ${diffs.join('; ')}.` : 'Same construction in the names; the two are different ERP codes for it (check which code is current).');
  const used = async (item: string) => Number((await db.query(`SELECT count(*) AS n FROM enquiry_item i JOIN enquiry x ON x.docket_no = i.docket_no AND x.deleted_at IS NULL
      WHERE i.deleted_at IS NULL AND upper(btrim(i.propose_erp_item)) = upper(btrim($1))
        AND upper(regexp_replace(coalesce(i.party_item_name, ''), '[^A-Za-z0-9]', '', 'g')) = $2
        AND ($3::text IS NULL OR upper(btrim(coalesce(i.utility, x.utility, ''))) = upper(btrim($3)))`, [item, key(partyText), utility])).rows[0].n);
  const [na, ns] = [await used(appItem), await used(ssItem)];
  if (na || ns) parts.push(`History for this item text${utility ? ` (${utility})` : ''}: app's item used ${na} time(s), Smartsheet's ${ns} time(s).`);
  return parts.join(' ');
}

/** Write the reason on every app line whose item differs from Smartsheet's for the same line of the paired docket. */
export async function compareWithSmartsheet(db: Db, appDocket: string): Promise<number> {
  const rows = (await db.query(`SELECT i.id::text AS id, i.party_item_name, i.propose_erp_item AS app, i.remarks_of_proposer AS how, s.propose_erp_item AS ss,
        coalesce(nullif(btrim(i.utility), ''), e.utility) AS utility
      FROM enquiry_item i JOIN enquiry e ON e.docket_no = i.docket_no
      JOIN LATERAL (SELECT x.propose_erp_item FROM enquiry_item x WHERE x.docket_no = e.smartsheet_docket_no AND x.deleted_at IS NULL
                     AND upper(regexp_replace(coalesce(x.party_item_name, ''), '[^A-Za-z0-9]', '', 'g')) = upper(regexp_replace(coalesce(i.party_item_name, ''), '[^A-Za-z0-9]', '', 'g'))
                     ORDER BY x.id LIMIT 1) s ON true
     WHERE i.docket_no = $1 AND i.deleted_at IS NULL AND e.master = 'dashboard'`, [appDocket])).rows;
  let n = 0;
  for (const r of rows) {
    const app = String(r.app ?? '').trim(), ss = String(r.ss ?? '').trim();
    const code = (x: string) => x.split('@').pop()!.trim().toUpperCase();
    const note = app && ss && code(app) !== code(ss) ? await explainDifference(db, r.party_item_name ?? '', app, ss, r.how, r.utility) : null;
    await db.query(`UPDATE enquiry_item SET proposal_compare_note = $2 WHERE id::text = $1`, [r.id, note]);
    if (note) n++;
  }
  return n;
}
