// armouring's tender-desk sync routes run outside the web app, one per step:
//   node --import tsx --import /app/jobs/node-dry/register.mjs entries/tender-desk.ts <step>
//   dockets            = app/api/tender-desk/sync-dockets/route.ts
//   quotation          = app/api/tender-desk/sync-quotation/route.ts (no ?dryRun=1, as ofelia calls it)
//   costing-smartsheet = app/api/tender-desk/sync-costing-smartsheet/route.ts
// Each prints what its route answers; exit 0 where the route answered 200, 1 where it answered 500.
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// lib/tenderexec loads two modules that only exist inside Next.js; they get the files in tender-desk-stubs/ instead.
// No session here, as on ofelia's call: auth() is null.
// The app's own .ts files are ES modules, as Next.js and plain node load them. tsx would load them as CommonJS (package.json
// has no "type"), and then the dry-run hook's wrapped Prisma client is never used: its writes would not be caught.
const STUBS: Record<string, string> = { "server-only": "server-only.cjs", "@/auth": "auth.cjs" };
registerHooks({
  resolve: (specifier, context, next) => {
    if (specifier in STUBS) return { url: pathToFileURL(resolve("entries/tender-desk-stubs", STUBS[specifier])).href, shortCircuit: true };
    const found = next(specifier, context);
    return /^file:.*\.ts($|\?)/.test(found.url) && !found.url.includes("/node_modules/") ? { ...found, format: "module" } : found;
  },
});

// tsx compiles this file as CommonJS (package.json has no "type"), which has no top-level await: hence main().
async function main() {
  const { db } = await import("../lib/db.ts");
  const { withLog } = await import("../lib/tenderexec/activity-logger.ts");
  const { syncDocketFromSmartsheet } = await import("../lib/tenderexec/services/smartsheetDocketSync.ts");
  const { syncQuotationByDocketFromSmartsheet } = await import("../lib/tenderexec/services/quotationByDocketSyncService.ts");
  const { syncCostingFromSmartsheet } = await import("../lib/tenderexec/services/smartsheetCostingSync.ts");

  // The routes' withLog wrappers, meta lambdas copied as they are.
  async function runSyncDockets() {
    const stats = await syncDocketFromSmartsheet();
    return stats;
  }

  const syncDocketsWithLog = withLog(
    runSyncDockets,
    (stats) => ({
      action: "UPDATE",
      tableName: "TenderMerged",
      recordId: stats.updates.map((u) => u.referenceNo).join(",") || undefined,
      details: `Synced docketNo from Smartsheet: ${stats.foundInEmailSubject + stats.foundInEnquiryTender} updated (${stats.notFound} not found, ${stats.errors} errors, ${stats.totalBlank} blank total)`,
    }),
  );

  const syncQuotationWithLog = withLog(
    syncQuotationByDocketFromSmartsheet,
    (stats, options) =>
      options?.dryRun
        ? null
        : {
            action: "UPDATE" as const,
            tableName: "TenderMerged",
            details: `Synced quotationNo from Smartsheet: ${stats.updated} updated (${stats.notFound} not found, ${stats.skippedExisting} already set, ${stats.errors} errors, ${stats.total} scanned)`,
          },
  );

  async function runSyncCosting() {
    const stats = await syncCostingFromSmartsheet();
    return stats;
  }

  const syncCostingWithLog = withLog(
    runSyncCosting,
    (stats) => ({
      action: "CREATE" as const,
      tableName: "CostingSheetDetails",
      details: `Costing Smartsheet ${process.env.SALES_ENQUIRY_ITEM_LIST_ERP_ID?.trim() || "2033506099089284"}: created=${stats.created} matched=${stats.matched}/${stats.totalCandidates} skippedNoName=${stats.skippedNoName} scheduleMissing=${stats.scheduleMissing} qtyMissing=${stats.qtyMissing}`,
    }),
  );

  // The routes' POST bodies, after the job-secret check.
  const routes: Record<string, () => Promise<object>> = {
    dockets: async () => {
      const stats = await syncDocketsWithLog();
      return { success: true, stats };
    },
    quotation: async () => {
      const stats = await syncQuotationWithLog({ dryRun: false });
      return { success: true, stats };
    },
    "costing-smartsheet": async () => {
      const sheetId = process.env.SALES_ENQUIRY_ITEM_LIST_ERP_ID?.trim() || "2033506099089284";
      const stats = await syncCostingWithLog();
      return { success: true, sheetId, stats };
    },
  };

  const route = routes[process.argv[2]];
  if (!route) {
    console.error(`usage: entries/tender-desk.ts ${Object.keys(routes).join("|")}`);
    process.exit(2);
  }
  let code = 0;
  try {
    console.log(JSON.stringify(await route()));
  } catch (err) {
    console.log(JSON.stringify({ error: (err as Error).message }));
    code = 1;
  }
  await db.$disconnect();
  process.exit(code);
}

main();
