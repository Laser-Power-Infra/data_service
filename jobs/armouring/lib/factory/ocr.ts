// Phase 2: reads the photos of one entry (documents, tags, labels) into a draft, with Claude: the same model and key as
// the in-app assistant. The draft is only a proposal: a person checks it and saves. A value not on the photos is null.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { AI_MODEL } from "../assistant/ai.ts";
import { costOf } from "../assistant/ai-cost.ts";

export { isPoint, POINTS, POINT_LABEL, type Point } from "./points.ts";

/** Every field is required (structured output); "not on the photos" is null. `unsure` names fields read with doubt. */
export const ReceiptDraft = z.object({
  party: z.string().nullable(),
  docNo: z.string().nullable(),
  docDate: z.string().nullable(),
  lines: z.array(
    z.object({
      itemText: z.string().nullable(),
      itemCode: z.string().nullable(),
      qty: z.number().nullable(),
      unit: z.string().nullable(),
      weightKg: z.number().nullable(),
      lotNo: z.string().nullable(),
      drumCode: z.string().nullable(),
      unsure: z.array(z.string()),
    }),
  ),
  unsure: z.array(z.string()),
  note: z.string().nullable(),
});
export type ReceiptDraft = z.infer<typeof ReceiptDraft>;

export const CoilDraft = z.object({
  coilNo: z.string().nullable(),
  heatNo: z.string().nullable(),
  weightKg: z.number().nullable(),
  itemText: z.string().nullable(),
  bobbins: z.array(z.object({ bobbinNo: z.string().nullable(), weightKg: z.number().nullable(), unsure: z.array(z.string()) })),
  unsure: z.array(z.string()),
  note: z.string().nullable(),
});
export type CoilDraft = z.infer<typeof CoilDraft>;

const COMMON = `You read photos taken at the cable plant of Laser Power & Infra (Kharagpur) and copy out what they show.
Rules:
- Copy numbers, codes and names exactly as printed or written. Never guess, round or fill in: a value not on the photos is null.
- When a value is hard to read (blur, glare, handwriting, cut off), still give your best reading and put the field's name in "unsure".
- Dates as YYYY-MM-DD. Weights in kg (convert tonnes to kg). Ignore anything that is not part of this material.
- note: one short line on anything that makes the photos unclear, else null.`;

const RECEIPT = `${COMMON}
These are photos of material received: an invoice, delivery challan or transfer slip, and/or tags and labels on coils, bags, drums or batches.
- party: who sent it (supplier, sister company, or the in-house unit), never Laser Power & Infra Kharagpur itself.
- docNo / docDate: the invoice, challan or transfer slip number and date.
- lines: one per material line. itemText = the description as written; itemCode = an item code only if printed; qty and unit as on the document; weightKg = net weight; lotNo = coil, lot or batch number; drumCode = drum number or code, for drums.
- Several tags of the same item each give one line with their own lot and weight.`;

const COIL = `${COMMON}
These are photos of a steel armour coil (its tag) and the bobbins wound from it.
- coilNo, heatNo, weightKg, itemText (strip or wire size as on the tag) come from the coil tag.
- bobbins: one per bobbin number seen, with its weight if written.`;

export type Photo = { mimeType: string; data: Buffer };

export async function readPhotos<T extends z.ZodType>(schema: T, system: string, photos: Photo[], key: string): Promise<{ draft: z.infer<T>; costUsd: number }> {
  const client = new Anthropic({ apiKey: key });
  const content: Anthropic.ContentBlockParam[] = [
    ...photos.map((p): Anthropic.ContentBlockParam => ({ type: "image", source: { type: "base64", media_type: p.mimeType as "image/jpeg" | "image/png" | "image/webp", data: p.data.toString("base64") } })),
    { type: "text", text: `${photos.length} photo(s) of one entry. Read them into the fields.` },
  ];
  const msg = await client.messages.parse({ model: AI_MODEL, max_tokens: 4000, system, output_config: { format: zodOutputFormat(schema) }, messages: [{ role: "user", content }] });
  if (!msg.parsed_output) throw new Error(msg.stop_reason === "refusal" ? "The reader declined these photos." : "The reader gave no answer.");
  return { draft: msg.parsed_output as z.infer<T>, costUsd: costOf(msg.usage) };
}

export const readReceipt = (photos: Photo[], key: string) => readPhotos(ReceiptDraft, RECEIPT, photos, key);
export const readCoil = (photos: Photo[], key: string) => readPhotos(CoilDraft, COIL, photos, key);
