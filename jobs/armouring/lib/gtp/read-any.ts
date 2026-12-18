// Compare for any Real GTP file (user, 15-Dec-26): a PDF (scanned or not), a picture, or any other file that is not Word or
// Excel is read by the AI into the GTP tables, written in the shape lib/gtp/compare.ts realGtpRows already reads.
// The AI only copies the table; the comparison itself stays the code's own (lib/gtp/compare.ts compareGtp).
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import JSZip from "jszip";
import { z } from "zod";
import { gtpEnv } from "./env.ts";
import { labelKey } from "./compare.ts";
import type { DocxBlock } from "./preview.ts";

const IMAGE: Record<string, "image/png" | "image/jpeg" | "image/gif" | "image/webp"> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
/** The API takes a picture of 5 MB at most. */
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;

const tables = z.object({
  tables: z.array(
    z.object({
      title: z.string().describe("The product / cable this table is for, as the file names it; empty if none"),
      rows: z.array(
        z.object({
          description: z.string().describe("The parameter, copied as written; a sub-row keeps its parent's words in front"),
          unit: z.string(),
          required: z.string().describe("The client's required / specified value, copied as written; empty if none"),
          offered: z.string().describe("The bidder's offered / guaranteed value, copied as written; empty if none"),
        }),
      ),
    }),
  ),
});
export type AiTables = z.infer<typeof tables>;

const HEADER = ["Description", "Unit", "Required", "Offered"];
const cell = (text: string) => ({ text, span: 1, merge: "" as const });

/** The AI's tables as Word-file blocks: the title as the paragraph before, then a table with the fixed header. */
export const aiBlocks = (read: AiTables): DocxBlock[] =>
  read.tables.flatMap((t) => [{ text: t.title }, { rows: [HEADER, ...t.rows.map((r) => [r.description, r.unit, r.required, r.offered])].map((r) => r.map(cell)) }]);

/** The readable text of a file that is neither PDF nor picture (.doc, .rtf, .odt, .txt …): best effort, runs of plain characters. */
export async function looseText(name: string, bytes: Uint8Array): Promise<string> {
  if (/\.(odt|ods|docm|dotx|pptx)$/i.test(name)) {
    const zip = await JSZip.loadAsync(bytes).catch(() => null);
    const xml = (await zip?.file(/(content|document)\.xml$/)[0]?.async("string")) ?? "";
    if (xml) return xml.replace(/<\/(text:p|w:p|w:tr|table:table-row)>/g, "\n").replace(/<\/(w:tc|table:table-cell)>/g, " | ").replace(/<[^>]+>/g, "");
  }
  const buf = Buffer.from(bytes);
  // A Word 97 file keeps its text as UTF-16 or as single bytes: both are tried, and only runs of 4+ readable characters kept.
  const runs = (s: string) => s.match(/[\p{L}\p{N}\p{P}\p{S} \t]{4,}/gu) ?? [];
  const a = runs(buf.toString("utf16le"));
  const b = runs(buf.toString("latin1"));
  return (a.join("").length > b.join("").length ? a : b).join("\n");
}

const PROMPT = `This file is a Guaranteed Technical Particulars (GTP) document for cables or conductors. Copy every GTP table in it.
One table per product (cable type / size). For each row give the parameter (description), its unit, the client's required or
specified value, and the bidder's offered or guaranteed value, each copied exactly as written: do not correct, convert or fill in
anything. A value that is not there is empty. A table that gives only one value column (e.g. "Guaranteed value") puts it under offered.
Leave out serial numbers, signatures, stamps and text that is not in a GTP table. If the file has no GTP table, give no tables.`;

/** Reads a Real GTP file that is not Word or Excel with the AI. Throws with the reader's words when it cannot. */
export async function readAnyGtp(name: string, bytes: Uint8Array, client?: Pick<Anthropic, "beta">): Promise<DocxBlock[]> {
  const ext = /\.([a-z0-9]+)$/i.exec(name.trim())?.[1].toLowerCase() ?? "";
  const data = Buffer.from(bytes).toString("base64");
  let file: Anthropic.Beta.BetaContentBlockParam;
  if (ext === "pdf") file = { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  else if (Object.hasOwn(IMAGE, ext)) {
    if (bytes.length > IMAGE_MAX_BYTES) throw new Error("This picture is larger than 5 MB, which the reader takes at most.");
    file = { type: "image", source: { type: "base64", media_type: IMAGE[ext], data } };
  } else {
    const text = (await looseText(name, bytes)).slice(0, 400_000); // same cost guard as lib/gtp/auto/tender.ts
    if (text.trim().length < 40) throw new Error("No readable text was found in this file.");
    file = { type: "text", text: `<file name="${name.replace(/"/g, "'")}">\n${text}\n</file>` };
  }
  client ??= new Anthropic(gtpEnv("ANTHROPIC_API_KEY") ? { apiKey: gtpEnv("ANTHROPIC_API_KEY") } : undefined);
  const message = await client.beta.messages
    .stream({
      model: "claude-opus-5-5",
      max_tokens: 32000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{ role: "user", content: [file, { type: "text", text: PROMPT }] }],
      output_config: { effort: "low", format: zodOutputFormat(tables) },
    })
    .finalMessage();
  if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") throw new Error(`The reader stopped early (${message.stop_reason}).`);
  const text = message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  return aiBlocks(tables.parse(JSON.parse(text)));
}

const pairs = z.object({
  pairs: z.array(z.object({ real: z.number().describe("Index in the Real GTP list"), auto: z.number().describe("Index in the AUTO GTP list") })),
});

/**
 * Pairs the Real GTP's row labels with the AUTO draft's labels that ask for the same thing in other words ("Name of
 * manufacturer" / "Manufacturer"), user 15-Dec-26. Only labels are sent, never values: the values are compared by code.
 * Gives { labelKey(real): labelKey(auto) }.
 */
export async function pairLabels(real: string[], auto: string[], client?: Pick<Anthropic, "beta">): Promise<Record<string, string>> {
  if (!real.length || !auto.length) return {};
  client ??= new Anthropic(gtpEnv("ANTHROPIC_API_KEY") ? { apiKey: gtpEnv("ANTHROPIC_API_KEY") } : undefined);
  const list = (xs: string[]) => xs.map((x, i) => `${i}: ${x}`).join("\n");
  const message = await client.beta.messages
    .stream({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{
        role: "user",
        content: `Two Guaranteed Technical Particulars (GTP) sheets for the same cable list their parameters in different words.
Pair each Real GTP parameter with the AUTO GTP parameter that asks for the same thing, e.g. "Name of manufacturer" and
"Manufacturer", "Max. DC resistance of conductor at 20 °C" and "Maximum DC resistance at 20 deg C". A pair must be the same
quantity of the same part of the cable: the messenger wire's conductor is not the phase conductor, insulation thickness is not
sheath thickness. Each AUTO parameter is used once at most. Leave out any parameter with no clear partner.

<real>
${list(real)}
</real>

<auto>
${list(auto)}
</auto>`,
      }],
      output_config: { effort: "low", format: zodOutputFormat(pairs) },
    })
    .finalMessage();
  if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") throw new Error(`The row pairing stopped early (${message.stop_reason}).`);
  const out: Record<string, string> = {};
  const used = new Set<number>();
  for (const p of pairs.parse(JSON.parse(message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""))).pairs) {
    if (real[p.real] === undefined || auto[p.auto] === undefined || used.has(p.auto)) continue; // an index the lists do not have is dropped
    used.add(p.auto);
    out[labelKey(real[p.real])] = labelKey(auto[p.auto]);
  }
  return out;
}

const verdicts = z.object({ same: z.array(z.number().describe("Index of a pair whose two values say the same thing")) });

/**
 * Which value pairs say the same thing in other words ("1.1 KV" / "1100 V", "IS 14255" / "IS:14255-1995", a misspelling),
 * user 15-Dec-26. Only pairs the code found different are sent. Gives the indices of the pairs that are the same.
 */
export async function sameValues(list: { label: string; real: string; auto: string }[], client?: Pick<Anthropic, "beta">): Promise<number[]> {
  if (!list.length) return [];
  client ??= new Anthropic(gtpEnv("ANTHROPIC_API_KEY") ? { apiKey: gtpEnv("ANTHROPIC_API_KEY") } : undefined);
  const message = await client.beta.messages
    .stream({
      model: "claude-opus-5-5",
      max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{
        role: "user",
        content: `Each line is one parameter of a cable's Guaranteed Technical Particulars, with the value in the Real GTP and the value in
the AUTO GTP draft. List the pairs whose two values say the same thing: the same figure in another unit or format ("1.1 KV" and
"1100 V", "500" and "500 m"), the same standard written differently ("IS 14255" and "IS:14255-1995"), the same words spelt or
ordered differently, or one value that holds the other in full with nothing that contradicts it. A different figure, tolerance,
material, standard or a value that adds a real requirement the other lacks is NOT the same. When unsure, leave it out.

${list.map((p, i) => `${i}: ${p.label} | Real: ${p.real} | AUTO: ${p.auto}`).join("\n")}`,
      }],
      output_config: { effort: "low", format: zodOutputFormat(verdicts) },
    })
    .finalMessage();
  if (message.stop_reason === "refusal" || message.stop_reason === "max_tokens") throw new Error(`The value check stopped early (${message.stop_reason}).`);
  const picked = verdicts.parse(JSON.parse(message.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(""))).same;
  return picked.filter((i) => Number.isInteger(i) && i >= 0 && i < list.length);
}
