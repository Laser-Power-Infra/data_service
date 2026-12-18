// Page summaries (laser-tender lib/pageSummary.ts, guideline 9.7): the drafts are the `summary` texts in lib/tender/pages.ts;
// an admin's edit is kept in page_summary (by page path, e.g. "/enquiry/items") and shown instead.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { TENDER_PAGES, type TenderPage } from "./pages.ts";

type Db = Pick<PrismaClient, "pageSummary" | "$transaction">;

/** laser-tender lib/pages.ts:142 */
export const MAX_SUMMARY_WORDS = 40;
/** The page's key in page_summary: its path. */
export const summaryKey = (p: Pick<TenderPage, "stage" | "slug">) => `/${p.stage}/${p.slug}`;

/** Saved texts by key. Empty while the table is not deployed (laser-tender lib/pageSummary.ts:8-15), so the drafts show. */
export async function readPageSummaries(db: Pick<PrismaClient, "pageSummary">): Promise<Record<string, string>> {
  try {
    return Object.fromEntries((await db.pageSummary.findMany({ select: { href: true, text: true } })).map((r) => [r.href, r.text]));
  } catch (e) {
    if ((e as { code?: string })?.code === "P2021") return {};
    throw e;
  }
}

/** The text a summary is saved as: whitespace collapsed, not empty, at most 40 words. Throws the reason otherwise. */
export function cleanSummary(key: string, text: string): string {
  if (!TENDER_PAGES.some((p) => summaryKey(p) === key)) throw new Error("Unknown page");
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) throw new Error("A page cannot be left without a summary");
  const words = clean.split(" ").length;
  if (words > MAX_SUMMARY_WORDS) throw new Error(`Keep the summary to ${MAX_SUMMARY_WORDS} words or fewer (this one has ${words})`);
  return clean;
}

/** laser-tender lib/pageSummary.ts:17-32: saved with its audit_log row in one transaction. */
export async function savePageSummary(db: Db, key: string, text: string, actor: string): Promise<{ key: string; text: string }> {
  const clean = cleanSummary(key, text);
  return db.$transaction(async (tx) => {
    const old = (await tx.$queryRaw<{ text: string }[]>`SELECT text FROM page_summary WHERE href = ${key} FOR UPDATE`)[0]?.text ?? null;
    await tx.pageSummary.upsert({ where: { href: key }, create: { href: key, text: clean, edited_by: actor }, update: { text: clean, edited_by: actor, edited_at: new Date() } });
    await tx.auditLog.create({ data: { actor, action: old === null ? "INSERT" : "UPDATE", table_name: "page_summary", pk: key, changes: { text: { old, new: clean } } } });
    return { key, text: clean };
  });
}
