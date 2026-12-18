// Phase 1b: reads one order-copy mail (text + PDF/photo attachments) into fields, with Claude. Same model and key as
// the in-app assistant. The answer is a fixed shape (structured output); a field the copy does not show is null.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { AI_MODEL } from "../assistant/ai.ts";
import { costOf } from "../assistant/ai-cost.ts";
import type { Mail } from "./gmail.ts";
import { OrderCopy } from "./match.ts";

const SYSTEM = `You read customer order copies (purchase orders, work orders, letters of award) received by Laser Power & Infra, a power cable maker, and copy out what they say.
Rules:
- Copy numbers and names exactly as printed. Never guess or fill in: a value that is not on the document is null.
- isOrderCopy: true only if the mail or its attachment is a customer's order (PO, work order, LOA, order amendment). Quotes, invoices, enquiries, reminders and newsletters are false.
- poNo: the customer's order number. contractNo: a contract, reference or sales-order number given in addition to it.
- poDate: the order date as YYYY-MM-DD.
- party: the customer (buyer) company name, not Laser Power & Infra.
- items: one per cable line. sizeSqmm = conductor size in sq mm (e.g. 300 for "4C x 300 sq mm"); cores = number of cores (3.5 allowed); qtyKm = quantity in km (convert metres to km).
- note: one short line on anything that makes this copy unclear (unreadable scan, several orders in one mail), else null.`;

export type Extracted = { fields: OrderCopy; costUsd: number };

export async function extractOrderCopy(mail: Mail, key: string): Promise<Extracted> {
  const client = new Anthropic({ apiKey: key });
  const files = mail.files.filter((f) => f.data);
  const content: Anthropic.ContentBlockParam[] = [
    ...files.map((f): Anthropic.ContentBlockParam =>
      f.mimeType === "application/pdf"
        ? { type: "document", title: f.name, source: { type: "base64", media_type: "application/pdf", data: f.data!.toString("base64") } }
        : { type: "image", source: { type: "base64", media_type: f.mimeType as "image/jpeg" | "image/png" | "image/webp" | "image/gif", data: f.data!.toString("base64") } },
    ),
    { type: "text", text: `Mail from: ${mail.sender}\nSubject: ${mail.subject}\nAttachments: ${mail.files.map((f) => f.name).join(", ") || "none"}\n\n${mail.text}` },
  ];
  const msg = await client.messages.parse({
    model: AI_MODEL,
    max_tokens: 4000,
    system: SYSTEM,
    output_config: { format: zodOutputFormat(OrderCopy) },
    messages: [{ role: "user", content }],
  });
  if (!msg.parsed_output) throw new Error(msg.stop_reason === "refusal" ? "The reader declined this mail." : "The reader gave no answer.");
  return { fields: msg.parsed_output, costUsd: costOf(msg.usage) };
}
