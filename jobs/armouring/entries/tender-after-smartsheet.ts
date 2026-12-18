// What armouring's tender smartsheet step does after its data sync, and only in a real run (lib/tender/sync/daily.ts):
// draft costings for pending dockets, the automatic costing batch, the AI-vs-team costing compare, and the GTP docket
// sync. None of it is data sync, so the Rust rewrite of the smartsheet step (rust/tender-smartsheet) leaves it out.
// This entry keeps it running: schedule it after `armouring-tender-smartsheet-rs`, and ONLY once the old
// `armouring-tender-smartsheet` job is retired (the old job still does all of this itself).
// The same calls with the same arguments as daily.ts; each part fails alone, as there.
import { db } from "../lib/db.ts";
import { prismaDb } from "../lib/tender/sql.ts";

if (process.env.DRY_RUN === "1") {
  // Costing calls a paid AI and has no rewrite to be compared with: a dry run of it does nothing.
  console.log("dry run: nothing to do (costing and GTP sync are not run dry)");
  process.exit(0);
}
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const pdb = prismaDb(db, 30 * 60_000);
const result: Record<string, unknown> = {};
let ok = true;
const part = async (name: string, run: () => Promise<unknown>) => {
  try {
    result[name] = await run();
  } catch (e) {
    ok = false;
    result[name] = { error: msg(e) };
    console.error(`[TenderAfterSmartsheet] ${name} failed:`, msg(e));
  }
};

await part("pending", async () => {
  const [{ processPending }, { todayIst }, { autoCostBatch }] = await Promise.all([import("../lib/tender/pending.ts"), import("../lib/tender/logistics-data.ts"), import("../lib/tender/auto-cost.ts")]);
  const pending = await processPending(pdb, { today: todayIst(), budgetMs: 60_000 });
  await autoCostBatch(pdb, todayIst(), 60_000).catch((e: unknown) => console.error("[TenderAfterSmartsheet] auto-cost:", msg(e)));
  return pending;
});
await part("costingCompare", async () => {
  const [{ compareCostings }, { todayIst }] = await Promise.all([import("../lib/tender/costing-compare.ts"), import("../lib/tender/logistics-data.ts")]);
  const c = await compareCostings(pdb, { today: todayIst(), days: 30, limit: 60 });
  return { ...c, errors: c.errors.slice(0, 10) };
});
await part("gtp", async () => {
  const [{ runGtpSync }, { readRealGtpSheet }] = await Promise.all([import("../lib/gtp/sync.ts"), import("../lib/gtp/real-sheet.ts")]);
  return runGtpSync(pdb, readRealGtpSheet);
});

console.log(JSON.stringify({ ok, ...result }, null, 2));
await db.$disconnect();
process.exit(ok ? 0 : 1);
