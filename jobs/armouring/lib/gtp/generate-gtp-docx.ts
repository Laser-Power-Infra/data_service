// Ported from laser-gtp-generation lib/generate-gtp-docx.ts (merge of 14-Dec-26). Same logic; changes are noted where made.
import { renderDocx, type RenderDocxOptions } from "./render-docx.ts";
import { validateAndFixGTPDocx } from "./validate-docx.ts";
import type { GTPDocumentData } from "./types.ts";

export interface GenerateDocxOptions {
  outputPath: string;
  orientation?: RenderDocxOptions["orientation"];
  titleBlockMode?: RenderDocxOptions["titleBlockMode"];
  titleBlockCustomRows?: RenderDocxOptions["titleBlockCustomRows"];
}

export async function generateGTPDocx(
  data: GTPDocumentData,
  options: GenerateDocxOptions
): Promise<Buffer> {
  const rawBuffer = await renderDocx(data, {
    orientation: options.orientation,
    titleBlockMode: options.titleBlockMode,
    titleBlockCustomRows: options.titleBlockCustomRows,
  });

  const buffer = await validateAndFixGTPDocx(rawBuffer);

  const fs = await import("fs");
  fs.writeFileSync(options.outputPath, buffer);

  return buffer;
}
