// Daily recost of offers not sent yet (laser-tender lib/costingRun.ts:266 recostUnsent, Puja 10 Dec 2026 item 5). The daily job
// imports `recostUnsent(db, istDate)`: db = our Prisma client (lib/db.ts) or a laser-tender style Db; actor stays RECOST_ACTOR.
import type { PrismaClient } from "../../generated/prisma/client.ts";
import { prismaDb } from "./prisma-db.ts";
import { recostUnsent as recost, RECOST_ACTOR, type Db } from "./run.ts";

export { RECOST_ACTOR };

export function recostUnsent(db: PrismaClient | Db, istDate: string) {
  return recost("$transaction" in db ? prismaDb(db) : db, istDate);
}
