// Fills the 8 cards' fields (guides v1, 26-Nov-26) on an issue built before them: node scripts/backfill-cards-v5.ts --issue=11 [--write]
// Plans again from the stored source tables with the issue's own rules version and day 0. Only when every planned row
// matches the stored row (machine, day, order, qty, job) does it write: the new card_plan columns and the card5_* rows.
// Writes nothing else; without --write it only checks.
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../lib/generated/prisma/client.ts";
import { planCard1 } from "../lib/cards/plan.ts";
import { RulesSchema } from "../lib/cards/rules.ts";
import type { Tables } from "../lib/cards/sources.ts";
import { notPlannedRows, toConfirmRows } from "../lib/cards/v5/lists.ts";
import { loadR2 } from "../lib/cards/v5/rules.ts";

try {
  process.loadEnvFile(".env");
} catch {}

const issueId = Number(process.argv.find((a) => a.startsWith("--issue="))?.slice(8));
const write = process.argv.includes("--write");
if (!issueId) {
  console.error("Usage: node scripts/backfill-cards-v5.ts --issue=<id> [--write]");
  process.exit(1);
}
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL! }) });
const day = (d: Date) => d.toISOString().slice(0, 10);

try {
  const issue = await db.cardIssue.findUniqueOrThrow({ where: { id: issueId } });
  if (!issue.rulesVersion) throw new Error("Issue has no rules version: it was not built by the v4 planner");
  const rules = RulesSchema.parse((await db.card1Rules.findUniqueOrThrow({ where: { version: issue.rulesVersion } })).rules);
  const [lots, orders, lines, drums, bom, rm, men, stored] = await Promise.all([
    db.kgpLot.findMany(), db.kgpOrder.findMany(), db.kgpOrderLine.findMany(), db.raccoonDrum.findMany(), db.bomLine.findMany(), db.rmStock.findMany(), db.machineMen.findMany(),
    db.cardPlan.findMany({ where: { issueId }, orderBy: { rowNo: "asc" } }),
  ]);
  const t = { lots, orders, lines, drums, bom, rm, men, sfgOrders: [] } as unknown as Tables;
  const plan = planCard1(t, day(issue.d0), rules);

  const key = (r: { machine: string; day: string; prodOrder: string; qty: number; job: string }) => `${r.machine}|${r.day}|${r.prodOrder}|${r.qty.toFixed(2)}|${r.job}`;
  const diffs = plan.rows.map((r, i) => [key(r), stored[i] ? key({ ...stored[i], day: day(stored[i].day) }) : "(none)"]).filter(([a, b]) => a !== b);
  console.log(`Issue ${issueId} (No. ${issue.cardNo}): planned ${plan.rows.length} rows, stored ${stored.length}, ${diffs.length} differ`);
  if (diffs.length || plan.rows.length !== stored.length) {
    for (const [a, b] of diffs.slice(0, 10)) console.log(`  planned ${a}\n  stored  ${b}`);
    throw new Error("The sources changed since this issue was built: not written");
  }

  const r2 = await loadR2(db);
  const np = notPlannedRows(plan.notPlanned5, r2);
  const tc = toConfirmRows(plan, r2, rules, men);
  console.log(`Not planned: ${np.length} groups · To confirm: ${tc.length} rows · rows with feeds: ${plan.rows.filter((r) => r.feeds?.length).length}`);
  if (!write) console.log("Check only. Run again with --write to store.");
  else {
    await db.$transaction(
      async (tx) => {
        for (const [i, r] of plan.rows.entries())
          await tx.cardPlan.update({ where: { id: stored[i].id }, data: { customer: r.customer, cable: r.cable, jobSpec: r.jobSpec, change: r.change ?? false, feeds: r.feeds ?? [] } });
        await tx.card5NotPlanned.deleteMany({ where: { issueId } }); // only this issue's own v5 rows, so a second run does not double them
        await tx.card5ToConfirm.deleteMany({ where: { issueId } });
        await tx.card5NotPlanned.createMany({ data: np.map((n, seq) => ({ ...n, issueId, seq })) });
        await tx.card5ToConfirm.createMany({ data: tc.map((x, i) => ({ ...x, issueId, seq: i + 1 })) });
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
    console.log("Stored.");
  }
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
