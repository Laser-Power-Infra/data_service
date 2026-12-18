// npm run sync:dhulagori: pull ERP and Grid into this app's database from the command line.
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../lib/generated/prisma/client.ts";
import { syncAll } from "../lib/dhulagori/sync.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
const db = new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.DATABASE_URL }) });
const result = await syncAll(db);
console.table(result);
await db.$disconnect();
process.exit(result.every((r) => r.ok) ? 0 : 1);
