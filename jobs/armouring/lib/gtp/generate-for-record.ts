// Ported from laser-gtp-generation lib/generate-for-record.ts (merge of 14-Dec-26). Same logic; changes are noted where made.
// Changed: our database client and model names (gtp_docket, gtp_auto_run); uploaded files come from private Vercel Blob
// (lib/gtp/files.ts), files copied from the old app still from their Google Drive link.
import { db as prisma } from "../db.ts";
import { parseWorkbooksToGTPTables } from "./excel-to-gtp.ts";
import { splitGtpTablesBySize } from "./split-gtp-tables.ts";
import { generateGTPDocx } from "./generate-gtp-docx.ts";
import { generateGtpPdf } from "./generate-gtp-pdf.ts";
import { toTables, type GtpItem } from "./auto/draft.ts";
import { isGtpFilePath, gtpFileBytes } from "./files.ts";
import type { GTPTable } from "./types.ts";
import fs from "fs";
import path from "path";
import os from "os";

export type GenerateResult =
  | { ok: true; buffer: Buffer; version: number; filename: string }
  | { ok: false; status: number; error: string };

function extractFileId(driveUrl: string): string | null {
  const m = driveUrl.match(/\/d\/([^/]+)/);
  return m ? m[1] : null;
}

/**
 * "excel": the uploaded workbooks. "auto": the client copy of the latest AUTO GTP draft.
 * "auto-draft": the internal draft with sources and flags; it takes no version number.
 */
export type GtpSource = "excel" | "auto" | "auto-draft";

/** Builds the GTP document of a docket and takes the next version number. */
export async function generateGtpForRecord(
  recordId: string,
  outputFormat: "docx" | "pdf",
  pageOrientation: "portrait" | "landscape",
  source: GtpSource = "excel"
): Promise<GenerateResult> {
  const record = await prisma.gtpDocket.findUnique({
    where: { id: recordId },
    // Upload order decides the order of the tables in the document.
    include: { attachments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
  });

  if (!record) return { ok: false, status: 404, error: "Record not found" };
  if (source === "excel" && record.attachments.length === 0) {
    return { ok: false, status: 400, error: "No Excel files uploaded for this record" };
  }

  // Only the auto sources touch the run table, so Excel generation works before its migration.
  let autoTables: GTPTable[] | null = null;
  if (source !== "excel") {
    const run = await prisma.gtpAutoRun.findFirst({
      where: { recordId, status: "done" },
      orderBy: { createdAt: "desc" },
      select: { result: true },
    });
    const items = (run?.result as { items?: GtpItem[] } | null)?.items;
    if (!items?.length) {
      return { ok: false, status: 400, error: "No AUTO GTP draft for this record. Run AUTO GTP first." };
    }
    autoTables = toTables(items, source === "auto" ? "client" : "internal");
  }
  const isDraft = source === "auto-draft";

  const titleBlockMode =
    record.titleBlockMode === "custom" || record.titleBlockMode === "none"
      ? record.titleBlockMode
      : "standard";
  const titleBlockCustomRows: { label: string; value: string }[] = Array.isArray(
    record.titleBlockCustomRows
  )
    ? (record.titleBlockCustomRows as unknown as { label: string; value: string }[])
    : [];

  const version = (record.generationVersion ?? 0) + 1;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gtp-"));
  try {
    const filePaths: string[] = [];
    const failed: string[] = [];

    for (const [i, attachment] of (autoTables ? [] : record.attachments).entries()) {
      // Index prefix: two uploads may share a name. basename: the name comes
      // from the uploader and must not escape tmpDir.
      const filePath = path.join(tmpDir, `${i}_${path.basename(attachment.name)}`);
      if (isGtpFilePath(attachment.url)) {
        const data = await gtpFileBytes(attachment.url).catch(() => null);
        if (!data) { failed.push(attachment.name); continue; }
        fs.writeFileSync(filePath, data);
        filePaths.push(filePath);
        continue;
      }
      // shortcut: rows copied from the old app point at Google Drive files shared by link; move them to the store (or upload them again) before the Drive folder is closed.
      const fileId = extractFileId(attachment.url);
      const res = fileId
        ? await fetch(`https://drive.google.com/uc?export=download&id=${fileId}&confirm=t`)
        : null;

      // Drive answers 200 with an HTML page (virus-scan warning, sign-in) when
      // it will not serve the file itself.
      if (!res || !res.ok || res.headers.get("content-type")?.includes("text/html")) {
        console.warn("[Generate] Failed to download", attachment.name, res?.status);
        failed.push(attachment.name);
        continue;
      }

      fs.writeFileSync(filePath, Buffer.from(await res.arrayBuffer()));
      filePaths.push(filePath);
    }

    // A document silently missing one file's tables is worse than no document.
    if (failed.length > 0) {
      return { ok: false, status: 502, error: `Could not download: ${failed.join(", ")}` };
    }

    const tables = splitGtpTablesBySize(autoTables ?? (await parseWorkbooksToGTPTables(filePaths)));

    const data = {
      owner: record.utility || "",
      project: record.Project || "",
      contractor: record.partyName || "",
      loiNo: record.loiNo || "",
      tables,
    };
    const options = {
      outputPath: path.join(tmpDir, `output.${outputFormat}`),
      // Seven columns do not fit a portrait page.
      orientation: isDraft ? "landscape" : pageOrientation,
      titleBlockMode,
      titleBlockCustomRows,
    } as const;

    const buffer =
      outputFormat === "pdf"
        ? await generateGtpPdf(data, options)
        : await generateGTPDocx(data, options);

    // Only a successful generation consumes a version number; the internal draft never does.
    if (!isDraft) {
      await prisma.gtpDocket.update({
        where: { id: recordId },
        data: { generationVersion: version },
      });
    }

    return {
      ok: true,
      buffer,
      version: isDraft ? version - 1 : version,
      filename: isDraft
        ? `${record.docketNumber || "GTP"}_AUTO_DRAFT.${outputFormat}`
        : `${record.docketNumber || "GTP"}_v${version}.${outputFormat}`,
    };
  } catch (error) {
    console.error("[Generate] Failed:", error);
    return {
      ok: false,
      status: 500,
      error: `Generation failed: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
