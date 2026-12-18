// The laser-tender `Db` (lib/tender/costing/run.ts) over a Prisma client: rows come back as node-postgres gave them to laser-tender
// (bigint and numeric as text), so the ported code runs unchanged; `tx` runs a costing run in one interactive transaction.
import { Prisma, type PrismaClient } from "../../generated/prisma/client.ts";
import type { Db } from "./run.ts";

type Raw = Pick<PrismaClient, "$queryRawUnsafe">;
const asPg = (v: unknown) => (typeof v === "bigint" ? String(v) : Prisma.Decimal.isDecimal(v) ? (v as Prisma.Decimal).toString() : v);

function wrap(c: Raw): Db {
  return {
    async query(text, params = []) {
      const rows = await c.$queryRawUnsafe<Record<string, unknown>[]>(text, ...params);
      return { rows: rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, asPg(v)]))) };
    },
  };
}

/** Our Prisma client as a laser-tender Db. Transactions get 2 minutes: a docket of many items is a few hundred queries. */
export function prismaDb(client: PrismaClient): Db {
  return { ...wrap(client), tx: (fn) => client.$transaction((t) => fn(wrap(t)), { maxWait: 15_000, timeout: 120_000 }) };
}
