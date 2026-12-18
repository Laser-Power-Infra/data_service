// Ported from laser-gtp-generation lib/auto-gtp/tender.ts, working tree of 14-Dec-26 (with its uncommitted changes). Same logic; changes are noted where made.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { extractText } from "unpdf";
import * as XLSX from "xlsx";
import JSZip from "jszip";
import { PARAM_GUIDE, isVerified, type ClientFormatRow, type Requirement } from "./draft.ts";
import { gtpEnv } from "../env.ts";

// Spec v1.1 §6: the AI only reads tender documents and maps the client's format rows.
// It is given the stored page text, never the raw file, so every reference can be checked by code.

export type FileKind = "TS" | "BOQ" | "CLIENT_GTP_FORMAT" | "FILLED_GTP" | "AMENDMENT" | "OTHER";

export interface TenderFile {
  name: string;
  source: string;
  /** One entry per PDF page, per worksheet, or one for a Word file. */
  pages: string[];
  kind?: FileKind;
  /** Content hash: an unchanged file is not sent to the AI again on a later run. */
  sha?: string;
  /** Why the file was not read, when it was not. */
  flag?: string;
}

// Cost guard: about 100k tokens (roughly $0.40 of input) for one document. A longer one is flagged, not read.
// shortcut: split by page ranges if real tender specifications turn out longer than this.
const MAX_CHARS = 400_000;

/** Tokens used by one run, for the cost line in its notes. */
export interface Meter { input: number; output: number }

/** The text of a tender file, page by page. Files that cannot be read are flagged, never guessed. */
export async function fileToPages(name: string, data: Buffer): Promise<{ pages: string[]; flag?: string }> {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  try {
    if (ext === "pdf") {
      const { text } = await extractText(new Uint8Array(data));
      const pages = text.map((p) => p.trim());
      return pages.join("").length < 40
        ? { pages: [], flag: "No text layer (scanned PDF); needs OCR" }
        : { pages };
    }
    if (ext === "xls" || ext === "xlsx" || ext === "csv") {
      const book = XLSX.read(data, { type: "buffer" });
      return { pages: book.SheetNames.map((s) => `[Sheet: ${s}]\n${XLSX.utils.sheet_to_csv(book.Sheets[s], { blankrows: false })}`) };
    }
    if (ext === "docx") {
      const xml = await (await JSZip.loadAsync(data)).file("word/document.xml")?.async("string");
      if (!xml) return { pages: [], flag: "Word file has no document body" };
      const text = xml
        .replace(/<\/w:tc>/g, " | ")
        .replace(/<\/w:p>|<\/w:tr>/g, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
      return { pages: [text.trim()] };
    }
    return { pages: [], flag: `File type .${ext || "?"} is not read` };
  } catch (error) {
    return { pages: [], flag: `Could not be read (${error instanceof Error ? error.message.slice(0, 80) : "error"})` };
  }
}

let client: Anthropic | null = null;

async function ask<T>(schema: z.ZodType<T>, system: string, user: string, meter: Meter, light = false): Promise<T> {
  client ??= new Anthropic(gtpEnv("ANTHROPIC_API_KEY") ? { apiKey: gtpEnv("ANTHROPIC_API_KEY") } : undefined); // GTP_ANTHROPIC_API_KEY first (lib/gtp/env.ts)
  const message = await client.beta.messages
    .stream({
      model: "claude-opus-5-5",
      max_tokens: light ? 4000 : 16000,
      // If the model declines a request, the API retries it on a fallback model inside the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system,
      messages: [{ role: "user", content: user }],
      // Sorting files is easy work; reading a specification is not.
      output_config: { effort: light ? "low" : "medium", format: zodOutputFormat(schema) },
    })
    .finalMessage();
  meter.input += message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0);
  meter.output += message.usage.output_tokens;
  if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") {
    throw new Error(`AI stopped early (${message.stop_reason})`);
  }
  const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  return schema.parse(JSON.parse(text));
}

const KINDS = ["TS", "BOQ", "CLIENT_GTP_FORMAT", "FILLED_GTP", "AMENDMENT", "OTHER"] as const;

/** Sets `kind` on every readable file that has none yet, from its name and first pages. */
export async function classifyFiles(files: TenderFile[], meter: Meter): Promise<void> {
  const readable = files.filter((f) => f.pages.length > 0 && !f.kind);
  if (readable.length === 0) return;
  const listing = readable
    .map((f, i) => `<file index="${i}" name="${f.name}" pages="${f.pages.length}">\n${f.pages.join("\n").slice(0, 3000)}\n</file>`)
    .join("\n\n");
  const result = await ask(
    z.object({ files: z.array(z.object({ index: z.number(), kind: z.enum(KINDS) })) }),
    `You sort the documents attached to a cable / conductor tender enquiry. For each file give one kind:
TS: technical specification or the technical section of a tender (required values, standards, tests).
BOQ: bill / schedule of quantities or price schedule listing the items and quantities.
CLIENT_GTP_FORMAT: a Guaranteed Technical Particulars form from the client, to be filled by the bidder. The bidder's column (offered / guaranteed / response) is empty. The client's own column (specified / required values) may be filled.
FILLED_GTP: a Guaranteed Technical Particulars sheet that already has a manufacturer's offered or guaranteed values filled in.
AMENDMENT: corrigendum, amendment, addendum or clarification that changes the tender.
OTHER: anything else (mail print-outs, portal pages, NIT notices, commercial terms, price variation, drawings).
A GTP sheet with offered or guaranteed values in it is always FILLED_GTP, even when the client supplied it. When unsure between the two GTP kinds, answer FILLED_GTP.`,
    `Classify every file below. Return one entry per file index.\n\n${listing}`,
    meter,
    true
  );
  for (const { index, kind } of result.files) if (readable[index]) readable[index].kind = kind;
}

const extraction = z.object({
  items: z.array(z.object({
    item_index: z.number().describe("Index of the docket item these requirements apply to; -1 when they apply to every item"),
    requirements: z.array(z.object({
      param: z.string().describe("One key from the parameter list"),
      value: z.string().describe("The required value, copied character for character from inside the quote"),
      page: z.number().describe("Page number as given in the <page n> tag"),
      clause: z.string().describe("Clause or table number if the page states one, else empty"),
      quote: z.string().describe("A short passage copied character for character from that one page, containing the value"),
    })),
  })),
  client_format_rows: z.array(z.object({
    sl: z.string(),
    particulars: z.string(),
    unit: z.string(),
    param: z.string().describe("Matching key from the parameter list, or empty when no key matches"),
    specified: z.string().describe("The value the client's form specifies or requires on this row, copied character for character; empty when the row states none or says it is to be indicated by the bidder"),
    page: z.number().describe("Page number of the row, as given in the <page n> tag"),
    quote: z.string().describe("The row's text copied character for character from that page, containing the specified value; empty when specified is empty"),
  })),
  format_item_indexes: z.array(z.number()).describe("Indexes of the docket items this form is for: the items of the product the form describes (for example only the LV cables, only the MV cable of that voltage, only the overhead conductor). Empty only when the form covers every docket item"),
});

export interface Extraction {
  /** Requirements with the docket item they belong to (-1 = all items). */
  requirements: (Requirement & { itemIndex: number })[];
  format?: { rows: ClientFormatRow[]; itemIndexes: number[] };
}

/** Reads one tender document. Throws when the AI call fails; the caller flags the file. */
export async function extractFromFile(file: TenderFile, itemNames: string[], meter: Meter): Promise<Extraction> {
  const text = file.pages.map((p, i) => `<page n="${i + 1}">\n${p}\n</page>`).join("\n");
  if (text.length > MAX_CHARS) throw new Error(`document is too long (${file.pages.length} pages) for the cost limit`);

  const isFormat = file.kind === "CLIENT_GTP_FORMAT";
  const result = await ask(
    extraction,
    `You read tender documents for Laser Power & Infra Limited, a maker of power cables and overhead conductors, and report what the client REQUIRES. You never offer, calculate, convert or estimate a value.

Rules for every requirement:
- "quote" is a short passage copied character for character from ONE page of the document, and "page" is that page's number.
- "value" is copied character for character from inside the quote. Keep units and symbols as written. Do not translate, round or reformat.
- "param" is one key from the parameter list. Skip requirements that fit no key.
- Report a requirement once, for the docket item it applies to; use item_index -1 only when it clearly applies to all items.
- If you are not sure, leave it out. A missing requirement is fine; a wrong one is not.

Parameter list (key: meaning):
${PARAM_GUIDE}

${isFormat
  ? "This document is the client's BLANK GTP form. Put every row of the form into client_format_rows in the client's order, with the client's own serial number, wording and unit, the matching parameter key (empty when none matches), and the value the form itself specifies on that row, if any. Leave items empty: the form's own values travel in client_format_rows."
  : "Leave client_format_rows and format_item_indexes empty."}`,
    `Docket items:\n${itemNames.map((n, i) => `${i}: ${n}`).join("\n")}\n\nDocument "${file.name}":\n${text}`,
    meter
  );

  return {
    // A form's values stay on the form's rows; as requirements, two language copies of one form would "disagree".
    requirements: isFormat ? [] : result.items.flatMap((item) =>
      item.requirements.map((r) => ({ ...r, file: file.name, itemIndex: item.item_index }))
    ),
    format: isFormat && result.client_format_rows.length
      ? {
          // The same check as for requirements: a specified value that is not on the page is dropped.
          rows: result.client_format_rows.map(({ specified, page, quote, ...row }): ClientFormatRow =>
            specified && isVerified({ value: specified, page, quote } as Requirement, file.pages)
              ? { ...row, specified, specifiedRef: `${file.name} p.${page}` }
              : row
          ),
          itemIndexes: result.format_item_indexes,
        }
      : undefined,
  };
}
