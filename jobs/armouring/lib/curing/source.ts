// Read-only link to the Curing dashboard's own database (CURING_DATABASE_URL: a read-only role on its Neon database).
// Nothing is written there. Without the variable the Factory pages say it is not connected.
import { PrismaNeon } from "@prisma/adapter-neon";
import { PrismaClient } from "../generated/prisma/client.ts";
import type { CuringRow } from "./hotset.ts";

const g = globalThis as unknown as { curingDb?: PrismaClient };

export const curingConnected = () => !!process.env.CURING_DATABASE_URL;

function curingDb(): PrismaClient | null {
  if (!process.env.CURING_DATABASE_URL) return null;
  return (g.curingDb ??= new PrismaClient({ adapter: new PrismaNeon({ connectionString: process.env.CURING_DATABASE_URL }) }));
}

type Raw = {
  drumNo: string; line: string | null; prodOrders: string[] | null; unloadDate: Date | null; cycleNo: number | null;
  curingStartAt: Date | null; curingEndAt: Date | null; plannedHrs: unknown; actualHrs: unknown; timeCheck: string | null;
  status: string | null; result: string | null; hotSetPct: unknown; permanentSetPct: unknown; testedAt: Date | null;
};
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/**
 * Sioplas drums carrying any of these production orders, each curing cycle with its latest hot set test.
 * Returns null when the Curing dashboard is not connected or cannot be read (the page then says so).
 */
export async function curingForOrders(prodOrders: string[]): Promise<CuringRow[] | null> {
  const db = curingDb();
  if (!db) return null;
  if (!prodOrders.length) return [];
  try {
    const rows = await db.$queryRaw<Raw[]>`
      SELECT d."drumNo", l."name" AS line, d."prodOrders", d."unloadDate", c."cycleNo",
             c."curingStartAt", c."curingEndAt", c."plannedCuringHrs" AS "plannedHrs", c."actualCuringHrs" AS "actualHrs",
             c."timeCheck"::text AS "timeCheck", COALESCE(c."lotStatus", d."status")::text AS status,
             h."result"::text AS result, h."hotSetPct", h."permanentSetPct", h."testedAt"
      FROM drums d
      JOIN lines l ON l."id" = d."lineId"
      LEFT JOIN curing_logs c ON c."drumId" = d."id"
      LEFT JOIN LATERAL (SELECT * FROM hot_set_tests t WHERE t."curingLogId" = c."id" ORDER BY t."testedAt" DESC LIMIT 1) h ON true
      WHERE d."prodOrders" && ${prodOrders}::text[]
      ORDER BY d."unloadDate" DESC, d."drumNo", c."cycleNo"
      LIMIT 2000`;
    return rows.map((r) => ({ ...r, prodOrders: r.prodOrders ?? [], plannedHrs: num(r.plannedHrs), actualHrs: num(r.actualHrs), hotSetPct: num(r.hotSetPct), permanentSetPct: num(r.permanentSetPct) }));
  } catch (e) {
    console.error("Curing dashboard read failed", e);
    return null;
  }
}
