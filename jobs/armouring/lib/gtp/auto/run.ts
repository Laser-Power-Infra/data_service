// Ported from laser-gtp-generation lib/auto-gtp/run.ts, working tree of 14-Dec-26 (with its uncommitted changes). Same logic; changes are noted where made.
import { createHash } from "crypto";
import { parseItem } from "./parse-item.ts";
import {
  fetchItems, fetchRowAttachments, fetchOfficeFiles, fetchMasterRows, fetchSfgBoms,
  pickSpecRow, rowsWithCode, type SourceFile, type ErpItem,
} from "./sources.ts";
import { fileToPages, classifyFiles, extractFromFile, type TenderFile, type Extraction, type Meter } from "./tender.ts";
import { buildItem, isVerified, countValues, type GtpItem, type Requirement, type ClientFormatRow, type UtilityValue } from "./draft.ts";
import { gtpEnv } from "../env.ts";

export interface DraftResult {
  items: GtpItem[];
  /** Docket rows that get no GTP, with the reason. */
  skipped: { name: string; reason: string }[];
  /** Every tender file seen, read or not. */
  files: { name: string; source: string; kind?: string; pages: number; flag?: string }[];
  notes: string[];
  counts: ReturnType<typeof countValues> & { skipped: number };
  /** Stored page text of the files the AI read, so every page reference can be opened. */
  pages: Record<string, string[]>;
  /** What the AI said about each file, by content hash, so a later run does not pay for the same file again. */
  aiCache: AiCache;
}

export interface AiCache {
  /** The docket items the answers were given for; a changed item list makes the readings stale. */
  items: string;
  files: Record<string, { kind?: TenderFile["kind"]; data?: Extraction }>;
}

// Cost guards. Claude Opus 5.5: $4 per million input tokens, $20 per million output tokens.
const USD_PER_TOKEN = { input: 4 / 1e6, output: 20 / 1e6 };
/** Most tender text one run may send to the AI, in tokens (about 4 characters each). Default 400k, roughly $1.60. */
const RUN_INPUT_TOKENS = Number(process.env.AUTO_GTP_MAX_INPUT_TOKENS) || 400_000;
// When the limit is short, the documents that decide the most values are read first.
const READ_ORDER = ["CLIENT_GTP_FORMAT", "TS", "AMENDMENT", "BOQ"];

async function mapLimit<T, R>(list: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, list.length) }, async () => {
      while (next < list.length) {
        const i = next++;
        out[i] = await fn(list[i]);
      }
    })
  );
  return out;
}

const READ_KINDS = new Set(["TS", "BOQ", "CLIENT_GTP_FORMAT", "AMENDMENT"]);
/** Only these are given to the AI. A filled GTP never is (spec v1.1 §0: an existing GTP is never an input). */
export const isTenderInput = (file: Pick<TenderFile, "kind">) => !!file.kind && READ_KINDS.has(file.kind);

export interface Extracted { file: Pick<TenderFile, "name" | "kind" | "pages">; data: Extraction }

/**
 * What the tender says about one docket item: requirements that passed the quote check, by parameter.
 * `extractions` must have amendments last, so that an amendment replaces what the tender said.
 * shortcut: two amendments on the same parameter are taken in file order, not by date; read the dates when a tender has several.
 */
export function tenderFor(index: number, extractions: Extracted[]) {
  const requirements = new Map<string, Requirement>();
  const conflicts: string[] = [];
  const disputed = new Set<string>();
  const dropped: Requirement[] = [];
  let clientFormat: ClientFormatRow[] | undefined;
  let formatScore = -1;

  for (const { file, data } of extractions) {
    for (const req of data.requirements) {
      if (req.itemIndex !== -1 && req.itemIndex !== index) continue;
      if (!isVerified(req, file.pages)) { dropped.push(req); continue; }
      const amendment = file.kind === "AMENDMENT";
      const earlier = requirements.get(req.param);
      if (!amendment && (disputed.has(req.param) || (earlier && earlier.value !== req.value))) {
        // Spec v1.1 §6: when two documents disagree, neither is used; both are listed for the tech team.
        if (earlier) conflicts.push(`Tender documents disagree on ${req.param}: "${earlier.value}" (${earlier.file} p.${earlier.page}) vs "${req.value}" (${file.name} p.${req.page})`);
        requirements.delete(req.param);
        disputed.add(req.param);
        continue;
      }
      requirements.set(req.param, req);
    }
    const f = data.format;
    if (f && (f.itemIndexes.length === 0 || f.itemIndexes.includes(index))) {
      // A form that names this item beats one for "all items"; a copy marked "for reference only" loses to the form to be filled.
      const score = (f.itemIndexes.length ? 2 : 0) + (/reference only/i.test(file.name) ? 0 : 1);
      if (score > formatScore) { formatScore = score; clientFormat = f.rows; }
    }
  }
  return { requirements, conflicts, clientFormat, dropped };
}
const errorText = (e: unknown) => (e instanceof Error ? e.message : "failed");

// The whole run must end inside the route's 300 s; what is not downloaded by then is flagged, not waited for.
const DOWNLOAD_BUDGET_MS = 100_000;

async function loadTenderFiles(candidates: SourceFile[]): Promise<TenderFile[]> {
  const seen = new Set<string>();
  const deadline = Date.now() + DOWNLOAD_BUDGET_MS;
  const loaded = await mapLimit(candidates, 8, async (c): Promise<TenderFile | null> => {
    const left = deadline - Date.now();
    if (left <= 0) return { name: c.name, source: c.source, pages: [], flag: "Not downloaded: the run's time for downloads ran out. Run again" };
    try {
      const data = await Promise.race([
        c.download(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("too slow")), left)),
      ]);
      // The same file often sits on the row and in a mail.
      const hash = createHash("sha256").update(data).digest("hex");
      if (seen.has(hash)) return null;
      seen.add(hash);
      return { name: c.name, source: c.source, sha: hash, ...(await fileToPages(c.name, data)) };
    } catch (error) {
      return { name: c.name, source: c.source, pages: [], flag: `Download failed (${errorText(error)})` };
    }
  });
  return loaded.filter((f): f is TenderFile => f !== null);
}

/** Builds the draft GTP of a docket from its sources. `onStep` gets a short progress line. */
export async function buildDraft(
  record: { docketNumber: string; utility: string; items?: ErpItem[]; onlyCodes?: string[]; /** By ERP code: what the same utility's other tenders fixed (lib/gtp/auto/utility-spec.ts). */ utilitySpec?: Record<string, Record<string, UtilityValue>> },
  onStep: (step: string) => void | Promise<void> = () => {},
  previous?: AiCache
): Promise<DraftResult> {
  const notes: string[] = [];
  const meter: Meter = { input: 0, output: 0 };
  // shortcut: no AI read starts after this, so a run ends inside the route's 300 s. Move the run to a queue if tenders need longer.
  const aiDeadline = Date.now() + 200_000;

  await onStep("Reading items");
  const [allItems, rowFiles, office, sfg] = await Promise.all([
    record.items ?? fetchItems(record.docketNumber),
    fetchRowAttachments(record.docketNumber),
    fetchOfficeFiles(record.docketNumber),
    fetchSfgBoms(),
  ]);
  notes.push(...office.notes);
  if (allItems.length === 0) throw new Error("This docket has no rows in the ERP item lists");
  let erpItems = allItems.filter((i) => !i.skipped);
  if (record.onlyCodes?.length) {
    // one item line's GTP: only that ERP item
    const want = new Set(record.onlyCodes.map((c) => c.trim().toUpperCase()));
    erpItems = erpItems.filter((i) => want.has(i.erpCode.trim().toUpperCase()));
    if (erpItems.length === 0) throw new Error(`Item ${record.onlyCodes.join(", ")} is not a proposed ERP item of this docket`);
  }
  if (erpItems.length === 0) {
    // No ERP item proposed anywhere on the docket: draft from the party's item names, with the tender's values only.
    erpItems = allItems.filter((i) => i.unproposed);
    if (erpItems.length === 0) throw new Error(`None of the ${allItems.length} item rows is an item to make a GTP for (duplicates or not our product)`);
    notes.push("No ERP item is proposed on this docket yet: the draft shows the tender's values only. Master data (construction, weight, drum, type test) needs the ERP item");
  }
  const skipped = allItems.filter((i) => !erpItems.includes(i)).map((i) => ({ name: i.partyItemName, reason: i.skipped! }));

  await onStep(`${erpItems.length} items · reading masters`);
  const masters = await fetchMasterRows(erpItems);

  await onStep(`${erpItems.length} items · reading ${rowFiles.length + office.files.length} tender files`);
  const files = await loadTenderFiles([...rowFiles, ...office.files]);

  const aiCache: AiCache = { items: "", files: {} };
  // Requirements and client formats, per document. Amendments last: the latest corrigendum wins.
  const extractions: (Extracted & { file: TenderFile })[] = [];
  if (!gtpEnv("ANTHROPIC_API_KEY") && !process.env.ANTHROPIC_AUTH_TOKEN) {
    notes.push("Claude API key is not set: tender documents were not read");
  } else if (files.some((f) => f.pages.length > 0)) {
    try {
      const names = erpItems.map((i) => [i.partyItemName, i.erpName].filter(Boolean).join(" / "));
      aiCache.items = names.join("\n");
      const known = previous?.files ?? {};
      for (const f of files) f.kind = known[f.sha ?? ""]?.kind;
      await classifyFiles(files, meter);
      for (const f of files) {
        if (f.sha && f.kind) aiCache.files[f.sha] = { kind: f.kind };
        // Spec v1.1 §0: an existing GTP is never an input.
        if (f.kind === "FILLED_GTP") f.flag = "Filled GTP: left out (earlier GTPs are never an input)";
        else if (!f.kind && f.pages.length > 0) f.flag = "Not classified by the AI: not read";
      }
      const toRead = files.filter(isTenderInput).sort((a, b) => READ_ORDER.indexOf(a.kind!) - READ_ORDER.indexOf(b.kind!));
      await onStep(`${erpItems.length} items · AI reading ${toRead.length} tender documents`);
      const reusable = previous?.items === aiCache.items ? known : {};
      let planned = 0;
      await mapLimit(toRead, 4, async (file) => {
        const saved = reusable[file.sha ?? ""]?.data;
        if (saved) {
          // Unchanged file, unchanged items: the earlier reading is used again at no cost.
          extractions.push({ file, data: saved });
          aiCache.files[file.sha!].data = saved;
          return;
        }
        if (Date.now() > aiDeadline) { file.flag = "Not read by the AI: the run's time ran out. Run again"; return; }
        const tokens = Math.ceil(file.pages.join("").length / 4);
        if (planned + tokens > RUN_INPUT_TOKENS) { file.flag = "Not read by the AI: this run's cost limit was reached"; return; }
        planned += tokens;
        try {
          const data = await extractFromFile(file, names, meter);
          extractions.push({ file, data });
          if (file.sha) aiCache.files[file.sha].data = data;
        } catch (error) {
          file.flag = `AI could not read it (${errorText(error)})`;
        }
      });
      extractions.sort((a, b) => Number(a.file.kind === "AMENDMENT") - Number(b.file.kind === "AMENDMENT"));
    } catch (error) {
      notes.push(`Tender documents were not read: ${errorText(error)}`);
    }
  }

  const dropped = new Set<Requirement>();
  const items = erpItems.map((erp, index) => {
    const tender = tenderFor(index, extractions);
    tender.dropped.forEach((req) => dropped.add(req));
    const item = buildItem({
      erp,
      // Without an ERP name the party's wording only decides cable or conductor rows; no value is read from it.
      family: parseItem(erp.erpName || erp.partyItemName),
      utility: record.utility,
      // An empty name or code would match the sheets' blank rows.
      spec: erp.erpName ? pickSpecRow(masters.spec, erp.erpName, erp.erpCode, record.utility) : null,
      bom: erp.erpCode ? rowsWithCode(masters.bom, "Item Code", erp.erpCode)[0] ?? null : null,
      sfg: sfg && (erp.erpCode ? sfg.filter((b) => b.item_code?.toUpperCase() === erp.erpCode.toUpperCase()) : []),
      typeTests: erp.erpCode ? rowsWithCode(masters.typeTests, "ERP Code", erp.erpCode) : [],
      utilitySpec: erp.erpCode ? record.utilitySpec?.[erp.erpCode.trim().toUpperCase()] : undefined,
      requirements: tender.requirements,
      clientFormat: tender.clientFormat,
    });
    item.flags.push(...tender.conflicts);
    return item;
  });
  if (meter.input > 0) {
    const usd = meter.input * USD_PER_TOKEN.input + meter.output * USD_PER_TOKEN.output;
    notes.push(`AI usage: ${meter.input.toLocaleString("en-IN")} input and ${meter.output.toLocaleString("en-IN")} output tokens, about $${usd.toFixed(2)}`);
  }
  if (dropped.size > 0) notes.push(`${dropped.size} tender values were dropped: the quote was not found on the cited page`);

  return {
    items,
    skipped,
    files: files.map((f) => ({ name: f.name, source: f.source, kind: f.kind, pages: f.pages.length, flag: f.flag })),
    notes,
    counts: { ...countValues(items), skipped: skipped.length },
    pages: Object.fromEntries(extractions.map(({ file }) => [file.name, file.pages])),
    aiCache,
  };
}
