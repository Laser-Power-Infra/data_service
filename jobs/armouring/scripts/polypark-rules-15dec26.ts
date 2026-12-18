// Poly Park (Dhulagori) Club & Run rules – MD approved, 15-Dec-26. Run once:
//   node scripts/polypark-rules-15dec26.ts        (needs DATABASE_URL in .env; writes the dhulagori schema only)
// Same way as the MCP update_rule / delete_rule tools: nothing is removed. A changed rule is stored as a new row and the
// old row is marked replaced; a removed rule is marked deleted. Safe to re-run: a rule already changed is skipped.
import { PrismaNeon } from "@prisma/adapter-neon";
import { type Prisma, PrismaClient } from "../lib/generated/prisma/client.ts";
import { PLANTS } from "../lib/plants.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
if (!process.env.DATABASE_URL) {
  console.error("Needs DATABASE_URL in .env");
  process.exit(1);
}

const GIVEN = "2026-12-15";
const NOTE = "MD approved, 15-Dec-26";

/** New wording for rules that stay. */
const CHANGE: Record<string, { topic: string; rule: string }> = {
  "PCR-D-03": {
    topic: "General and IS conductor never mixed",
    rule: "General (normal) and IS conductor are never mixed in one lot. Read from the conductor name of the order in SFG: \"GENERAL\" = normal, \"IS\" = IS. Not from the MC series (L / SP).",
  },
  "PCR-E-01": {
    topic: "Poly Park armouring rates",
    rule: "Armouring rates, planned at rule rate: Armouring No-1 and No-4 wire 5 km/day, strip 7 km/day; Armouring No-6 and Multistrand 6 15 km/day, wire and strip.",
  },
};
/** Rules the MD replaced: no longer in force. */
const DELETE: Record<string, string> = {
  "PCR-D-05": "replaced by B1 (09-Dec-26): a lot is made on armour size and armouring machine only; insulation is no lot condition",
  "PCR-H-03": "replaced 09-Dec-26: an item that can run on Armouring No-1 goes in the No-1 lot of its strip size (B1, B3)",
  "PCR-J-03": "old PP lot names; only the lots the MD ticks in column K are planned (A5, 14-Dec-26)",
};

const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL }, { schema: (PLANTS.dhulagori as { schema: string }).schema }) });
try {
  await db.$transaction(async (tx) => {
    for (const [code, c] of Object.entries(CHANGE)) {
      const old = await tx.mdRules.findFirst({ where: { code, newRuleId: null, deletedAt: null } });
      if (!old) {
        console.log(`${code}: not in force – skipped`);
        continue;
      }
      if (old.rule === c.rule) {
        console.log(`${code}: already changed`);
        continue;
      }
      const details = { ...((old.details as Prisma.JsonObject | null) ?? {}), approved: NOTE };
      const row = await tx.mdRules.create({ data: { code, topic: c.topic, rule: c.rule, summary: null, details, givenOn: new Date(GIVEN) } });
      await tx.mdRules.update({ where: { id: old.id }, data: { newRuleId: row.id } });
      console.log(`${code}: changed (old rule ${old.id} kept as replaced, new rule ${row.id})`);
    }
    for (const [code, why] of Object.entries(DELETE)) {
      const { count } = await tx.mdRules.updateMany({ where: { code, newRuleId: null, deletedAt: null }, data: { deletedAt: new Date() } });
      console.log(`${code}: ${count ? `deleted (${why})` : "not in force – skipped"}`);
    }
  });
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
