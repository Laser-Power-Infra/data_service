// Compare on the Enquiry desk (user, 14-Dec-26): the Real GTP (a Word file on the docket's Smartsheet row) against the AUTO
// GTP draft, row by row, with the reason for each mismatch. Two pure steps, no AI and no network (labels worded differently
// are paired by the AI beforehand, lib/gtp/read-any.ts pairLabels, and handed in as `aliases`):
//   realGtpRows  - the Word file's tables (lib/gtp/preview.ts docxBlocks) as rows: product, description, unit, required, offered;
//   compareGtp   - those rows against the draft (lib/gtp/auto/run.ts DraftResult), one result and one reason per row.
// A reason is built only from what the draft itself recorded (status, flag, source, skipped, notes): nothing is guessed.
// It is run and stored by lib/gtp/desk.ts runCompare and shown on the shared table "gtp-compare-rows".
import type { DocxBlock, DocxCell } from "./preview.ts";

export type RealRow = { product: string; description: string; unit: string; required: string; offered: string };

const clean = (s: unknown) => String(s ?? "").replace(/\s+/g, " ").trim();
/** How two labels are matched: case, spaces and punctuation do not count. */
const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const distinct = (list: string[]) => [...new Set(list.filter(Boolean))];
/** A cable's cores × sizes, however written: "4C× 50 mm² (P) + 1CX 16 mm²" and "4 CORE X 50 SQ MM + 1 CORE X 16 SQ MM" both give "1x16 4x50". */
export const sizes = (title: unknown) =>
  [...String(title ?? "").matchAll(/(\d+)\s*(?:c|cores?)\s*[x×*]\s*(\d+(?:\.\d+)?)/gi)].map((m) => `${Number(m[1])}x${Number(m[2])}`).sort().join(" ");
/** The label form the AI's row pairs are keyed by. */
export const labelKey = (s: unknown) => norm(s);

// ---------------------------------------------------------------- the Real GTP file as rows
const DESC = /descri|particular|parameter|characteristic/i;
const UNIT = /^units?\b/i;
const SERIAL = /^(s(l|r)?\.?|serial|item)\s*(no|#)|^(#|no)\.?$/i;
const OFFERED = /offer|bidder|tenderer|vendor|furnish|quoted/i;
const REQUIRED = /requir|specif|desired|employer|purchaser/i;
const VALUE = /guarant|value|data/i;
const SUB_ROW = /^[-–—•]/;

type Kind = "desc" | "unit" | "required" | "offered" | "value" | "";
function columnKind(bottom: string, all: string): Kind {
  // The lowest header cell decides first: "Guaranteed Value" over "Required" is the Required column.
  for (const s of [bottom, all]) {
    if (DESC.test(s)) return "desc";
    if (UNIT.test(s)) return "unit";
    if (SERIAL.test(s)) return "";
    if (OFFERED.test(s)) return "offered";
    if (REQUIRED.test(s)) return "required";
  }
  return VALUE.test(all) ? "value" : "";
}

/** One cell per grid column: a cell that spans columns is repeated, a cell merged with the one above takes its text. */
function grid(rows: DocxCell[][]): { text: string; cont: boolean }[][] {
  const out: { text: string; cont: boolean }[][] = [];
  for (const row of rows) {
    const line = row.flatMap((c) => Array.from({ length: c.span }, () => ({ text: clean(c.text), cont: c.merge === "cont" })));
    line.forEach((c, i) => {
      if (c.cont) c.text = out.at(-1)?.[i]?.text ?? "";
    });
    out.push(line);
  }
  return out;
}

/**
 * The GTP tables of a Word file as rows. A table counts when a header row (one of its first four) names a description
 * column and at least one value column (Required / Offered, or one "Guaranteed value"); any other table is left out.
 * The product is the table's own title row, else the paragraph before the table.
 * shortcut: Word tables only, with the header in the table's first rows and one parameter per row. A GTP laid out
 * sideways (one column per product), as paragraphs, or as a picture gives no rows; add a reader for it when one turns up.
 */
export function realGtpRows(blocks: DocxBlock[]): RealRow[] {
  const out: RealRow[] = [];
  let before = "";
  let tableNo = 0;
  for (const block of blocks) {
    if ("text" in block) {
      before = clean(block.text) || before;
      continue;
    }
    tableNo++;
    const rows = grid(block.rows);
    // Two different texts at least: a title across the table ("Technical particulars of ...") is not the header.
    const top = rows.slice(0, 4).findIndex((r) => r.some((c) => !c.cont && DESC.test(c.text)) && distinct(r.map((c) => c.text)).length > 1);
    if (top < 0) continue;
    const descCols = rows[top].flatMap((c, i) => (DESC.test(c.text) ? [i] : []));
    // The header goes on while the Description cell is merged downwards, or the row holds only header words.
    let bottom = top;
    const headerWord = (c: { text: string; cont: boolean }) => c.cont || !c.text || (c.text.length <= 40 && (OFFERED.test(c.text) || REQUIRED.test(c.text) || VALUE.test(c.text) || UNIT.test(c.text)));
    while (rows[bottom + 1] && (descCols.some((i) => rows[bottom + 1][i]?.cont) || (rows[bottom + 1].every(headerWord) && rows[bottom + 1].some((c) => !c.cont && c.text)))) bottom++;

    const kinds = rows[bottom].map((c, i) => (descCols.includes(i) ? "desc" : columnKind(c.text, distinct(rows.slice(top, bottom + 1).map((r) => r[i]?.text ?? "")).join(" "))));
    const col = (kind: Kind) => kinds.indexOf(kind);
    // A single "Guaranteed value" column is the offer; beside an Offered column it is the requirement.
    const offered = col("offered") >= 0 ? col("offered") : col("value");
    const required = col("required") >= 0 ? col("required") : col("offered") >= 0 ? col("value") : -1;
    if (offered < 0 && required < 0) continue;

    const title = rows.slice(0, top).map((r) => distinct(r.map((c) => c.text))).filter((t) => t.length === 1).at(-1)?.[0];
    const product = title || before || `Table ${tableNo}`;
    before = "";
    let parent: RealRow | null = null; // the last row that is not a "- sub row"
    for (const row of rows.slice(bottom + 1)) {
      const at = (i: number) => (i >= 0 ? row[i]?.text ?? "" : "");
      let description = distinct(descCols.map(at)).join(" ");
      if (!description || (row.length > 1 && row.every((c) => c.text === row[0].text))) continue; // an empty line, or a heading across the whole table
      const made: RealRow = { product, description, unit: at(col("unit")), required: at(required), offered: at(offered) };
      if (!SUB_ROW.test(description)) parent = made;
      else if (parent) {
        // "- Diameter" under "Reel dimensions" in the same column: the parent's words come first, and a parent without values of its own is not a row.
        made.description = description = `${parent.description} ${description}`;
        if (out.at(-1) === parent && !parent.required && !parent.offered) out.pop();
      }
      out.push(made);
    }
  }
  return out;
}

// ---------------------------------------------------------------- the comparison
export const RESULTS = ["Match", "Different", "Blank in AUTO", "Blank in Real", "Only in Real", "Only in AUTO"] as const;
export type Result = (typeof RESULTS)[number];
export type CompareRow = { product: string; particulars: string; unit: string; required: string; offered: string; auto: string; result: Result; reason: string };
export type CompareSummary = { rows: number; counts: Record<Result, number>; reasons: { reason: string; count: number }[]; notes: string[] };

/** The stored draft is JSON written by an earlier run: every field is read as it may be missing. */
type DraftValue = { particulars?: unknown; unit?: unknown; value?: unknown; sourceType?: unknown; sourceRef?: unknown; status?: unknown; flag?: unknown };
type DraftItem = { title?: unknown; flags?: unknown; values?: unknown };
/** The run's own "AI usage: … tokens, about $…" note (lib/gtp/auto/run.ts): kept in the draft, not shown in a comparison. */
export const COST_NOTE = /^(AUTO's note: )?AI usage:/i;
export type Draft = { items?: unknown; skipped?: unknown; notes?: unknown } | null | undefined;
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]).filter((x) => x && typeof x === "object") : []);

export const BLANK_FORMAT_NOTE = "The Real GTP has no offered values: it looks like the client's blank format, so AUTO is compared with the required values.";

const SOURCE_WORDS: Record<string, string> = {
  TENDER: "the tender papers", ERP: "the ERP item list", SPEC_MASTER: "the Specification Master", BOM: "the Master BOM",
  SFG: "the factory BOM (SFG)", TYPE_TEST: "the type test list", CONSTANT: "Laser's own fixed values",
  UTILITY_SPEC: "the same utility's other docket", IS: "the IS table", CALC: "a calculation", LASER_PRACTICE: "Laser practice",
};
/** "the Master BOM (MASTER BOM ACTUAL › row 12)"; "" when the draft recorded no source. */
export function sourceWords(v: { sourceType?: unknown; sourceRef?: unknown }): string {
  const type = clean(v.sourceType);
  if (!type) return "";
  const ref = clean(v.sourceRef);
  return (Object.hasOwn(SOURCE_WORDS, type) ? SOURCE_WORDS[type] : type) + (ref ? ` (${ref})` : "");
}

// The one map from the draft's flag strings (lib/gtp/auto/draft.ts) to the reader's wording. A flag that is not here is shown as written.
const FLAG_WORDS: Record<string, string> = {
  "No matching parameter": "Laser has no source for this parameter; a required figure is not copied as the offer.",
  "Reference master not available yet": "The reference master for this parameter is not available yet, so AUTO leaves it blank.",
  "Laser current-rating table not available yet": "Laser's current-rating table is not available yet, so AUTO leaves it blank.",
  "Short-circuit constants not available yet": "The short-circuit constants are not available yet, so AUTO leaves it blank.",
  "Needs the IS thickness tables": "This needs the IS thickness tables, which AUTO does not have yet.",
  "Not calculated: no IS table in the app for this cable, or a value it needs is missing": "AUTO could not calculate this: the app has no IS table for this cable, or a value it needs is missing.",
  "No verified IS table for this standard / voltage grade in the app: add the table or take it from the spec": "The tender gives no value and AUTO has no verified IS table for this standard and voltage grade.",
  "No source in spec, IS or Laser practice: left blank": "Neither the tender, the IS tables nor Laser practice gives this value, so it is left blank.",
  "Not Sunilji's value: check against Laser practice": "This is from Laser's masters, not Sunilji's own value: check it against Laser practice.",
  "Spec does not say strip or wire: both are permitted by IS 7098-2": "The tender does not say strip or wire armour; IS 7098-2 allows both, so check which applies.",
  "Needs overall diameter": "This needs the overall diameter, which AUTO cannot work out yet.",
  "Not stated in the tender documents read": "AUTO takes this only from the tender, and the tender papers it read do not state it.",
  "No ERP item proposed yet": "No ERP item is proposed for this product yet, so AUTO has no master data for it.",
  "BOM weight, not cross-checked with geometry (densities not available yet)": "The weight is the Master BOM's figure; it is not yet cross-checked with the cable's geometry.",
  "Drum type only; size needs overall diameter": "AUTO has only the drum type here, not a size: the size needs the overall diameter.",
  "Drum of an earlier factory BOM; capacity for this length not checked (needs overall diameter)": "The drum is the one an earlier factory BOM used; its capacity for this length is not checked.",
  "Report number taken from a file name; check it": "The type test report number was read from a file name and needs a check.",
  "Validity date not readable; check against the tender": "The type test report's validity date could not be read; check it against the tender.",
};
const FLAG_STARTS: [string, (rest: string) => string][] = [
  ["From the Specification Master row of another utility", (rest) => `The value is from the Specification Master row of another utility${rest}; check that it applies here.`],
  ["Report expired on", (rest) => `The type test report expired on${rest}.`],
];
/** A draft flag in the reader's words. */
export function flagWords(flag: unknown): string {
  const text = clean(flag);
  if (!text) return "";
  if (Object.hasOwn(FLAG_WORDS, text)) return FLAG_WORDS[text];
  for (const [start, say] of FLAG_STARTS) if (text.startsWith(start)) return say(text.slice(start.length));
  return `AUTO's note: ${text}${/[.!?]$/.test(text) ? "" : "."}`;
}

/** Text values match whatever their case and spacing ("WEST BENGAL- 721301" / "West Bengal -721301"); digits and dots still count. */
const soft = (s: string) => s.toLowerCase().replace(/\s+/g, "").replace(/\.$/, "");
/** A Real value and an AUTO value the AI found to say the same thing ("1.1 KV" / "1100 V"), user 15-Dec-26. */
export const valueKey = (auto: string, real: string) => `${soft(auto)}\u0000${soft(real)}`;
const number = (s: string) => (/^[-+]?(\d[\d,]*\.?\d*|\.\d+)$/.test(s) ? Number(s.replace(/,/g, "")) : null);
const round = (n: number, digits: number) => String(Number(n.toFixed(digits)));

/** One Real row against the draft value on the same row (null: the draft has no such row). */
function compareRow(real: RealRow, v: DraftValue | null, alike: ReadonlySet<string> = new Set()): CompareRow {
  const base = { product: real.product, particulars: real.description, unit: real.unit, required: real.required, offered: real.offered };
  if (!v) return { ...base, auto: "", result: "Only in Real", reason: "This row of the Real GTP is not in the AUTO draft." };
  const auto = clean(v.value);
  const flag = flagWords(v.flag);
  const from = sourceWords(v);
  const also = flag ? ` ${flag}` : "";
  const theirs = real.offered || real.required; // the offer when the Real GTP has one, else the requirement
  const says = real.offered ? "offers" : "requires";
  if (!auto) return { ...base, auto, result: "Blank in AUTO", reason: flag || "AUTO has no value for this row." };
  if (!theirs) return { ...base, auto, result: "Blank in Real", reason: flag ? `${flag}${from ? ` From ${from}.` : ""}` : `The Real GTP gives no value here; AUTO's value is from ${from || "a source the draft did not record"}.` };
  const a = number(auto);
  const b = number(theirs);
  if (a !== null && b !== null ? a === b : soft(auto) === soft(theirs)) {
    return { ...base, auto, result: "Match", reason: `Same as the Real GTP's ${real.offered ? "offered" : "required"} value.${also}` };
  }
  if (alike.has(valueKey(auto, theirs))) return { ...base, auto, result: "Match", reason: `Says the same as the Real GTP's ${real.offered ? "offered" : "required"} value, in other words.${also}` };
  const took = `AUTO took ${auto}${from ? ` from ${from}` : ""}; the Real GTP ${says} ${theirs}`;
  if (a === null || b === null) return { ...base, auto, result: "Different", reason: `${took}.${also}` };
  const gap = `${round(Math.abs(a - b), 6)} ${a > b ? "more" : "less"}`;
  return { ...base, auto, result: "Different", reason: `${took}: ${gap}${b ? ` (${round((Math.abs(a - b) / Math.abs(b)) * 100, 1)} % apart)` : ""}.${also}` };
}

/**
 * The Real GTP's rows against a draft. Products are paired with draft items by title (one holds the other), else by
 * their rows: more than half of the rows of the longer of the two are in both (the draft follows the client's rows when
 * the tender gave a format). Rows are paired by description.
 * Labels are the same but for case, spaces and punctuation, or paired in `aliases`. Products also pair by their cores × sizes,
 * or when each side has just one.
 */
export function compareGtp(real: RealRow[], draft: Draft, aliases: Record<string, string> = {}, alike: ReadonlySet<string> = new Set()): { rows: CompareRow[]; summary: CompareSummary } {
  // Same row: the same label, or one the AI paired with it (lib/gtp/read-any.ts pairLabels), user 15-Dec-26.
  const same = (realLabel: string, draftLabel: unknown) => norm(realLabel) === norm(draftLabel) || (Object.hasOwn(aliases, norm(realLabel)) && aliases[norm(realLabel)] === norm(draftLabel));
  const items = arr<DraftItem>(draft?.items).map((item) => ({ title: clean(item.title), flags: Array.isArray(item.flags) ? item.flags.map(clean).filter(Boolean) : [], values: arr<DraftValue>(item.values) }));
  const skipped = arr<{ name?: unknown; reason?: unknown }>(draft?.skipped);
  const draftNotes: unknown[] = Array.isArray(draft?.notes) ? draft.notes : [];
  const products = distinct(real.map((r) => r.product)).map((name) => ({ name, rows: real.filter((r) => r.product === name) }));

  const pairs = products.flatMap((p, pi) =>
    items.map((item, ii) => {
      const a = norm(p.name);
      const b = norm(item.title);
      const share = p.rows.filter((r) => item.values.some((v) => same(r.description, v.particulars))).length / Math.max(p.rows.length, item.values.length);
      const sized = sizes(p.name);
      const sameSizes = sized !== "" && sized === sizes(item.title); // "4C× 50 mm² + 1CX 16" is "4 CORE X 50 SQ MM + 1 CORE X 16 SQ MM"
      const only = products.length === 1 && items.length === 1; // one product on each side: they are the same one
      return { pi, ii, score: (a && b && (a.includes(b) || b.includes(a))) || sameSizes ? 2 : share > 0.5 ? share : only ? 0.01 : 0 };
    }),
  );
  const itemOf = new Map<number, number>();
  for (const { pi, ii, score } of pairs.sort((x, y) => y.score - x.score)) {
    if (score > 0 && !itemOf.has(pi) && ![...itemOf.values()].includes(ii)) itemOf.set(pi, ii);
  }

  const rows: CompareRow[] = [];
  const onlyAuto = (product: string, v: DraftValue, reason: string): CompareRow => ({ product, particulars: clean(v.particulars), unit: clean(v.unit), required: "", offered: "", auto: clean(v.value), result: "Only in AUTO", reason });
  products.forEach((p, pi) => {
    const item = itemOf.has(pi) ? items[itemOf.get(pi)!] : null;
    if (!item) {
      const why = skipped.find((s) => norm(s.name) && (norm(s.name).includes(norm(p.name)) || norm(p.name).includes(norm(s.name))));
      const reason = why ? `No AUTO GTP for this product. The draft left it out: ${clean(why.reason) || "no reason recorded"}.` : itemOf.size < items.length ? "No AUTO GTP for this product: none of the draft's items could be matched to it." : "No AUTO GTP for this product: it is not an item on the docket."; // every item of the draft is paired: this product is not among the docket's items
      for (const r of p.rows) rows.push({ ...compareRow(r, null), reason });
      return;
    }
    const left = [...item.values];
    for (const r of p.rows) {
      // The exact label first, then the one the AI paired.
      let at = left.findIndex((v) => norm(v.particulars) === norm(r.description));
      if (at < 0) at = left.findIndex((v) => same(r.description, v.particulars));
      rows.push(compareRow(r, at < 0 ? null : left.splice(at, 1)[0], alike));
    }
    for (const v of left) rows.push(onlyAuto(p.name, v, "This row of the AUTO draft is not in the Real GTP."));
  });
  const paired = new Set(itemOf.values());
  items.forEach((item, ii) => paired.has(ii) || item.values.forEach((v) => rows.push(onlyAuto(item.title, v, "The Real GTP has no table for this item."))));

  const counts = Object.fromEntries(RESULTS.map((r) => [r, rows.filter((x) => x.result === r).length])) as Record<Result, number>;
  const tally = new Map<string, number>();
  for (const r of rows) if (r.result !== "Match") tally.set(r.reason, (tally.get(r.reason) ?? 0) + 1);
  const reasons = [...tally].map(([reason, count]) => ({ reason, count })).sort((x, y) => y.count - x.count).slice(0, 6);
  const notes = [
    ...(real.length && real.every((r) => !r.offered) ? [BLANK_FORMAT_NOTE] : real.some((r) => !r.offered) ? ["AUTO is compared with the Real GTP's offered value where it has one, otherwise with the required value."] : []),
    ...items.filter((i) => i.flags.length).map((i) => `AUTO's check on ${i.title || "an item"}: ${i.flags.join("; ")}.`),
    // what a run cost is not a reason for a mismatch (user, 15-Dec-26)
    ...draftNotes.map(clean).filter((n) => n && !COST_NOTE.test(n)).map((n) => `AUTO's note: ${n}`),
  ].slice(0, 12);
  return { rows, summary: { rows: rows.length, counts, reasons, notes } };
}
