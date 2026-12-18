import { db } from "../db.ts";
import type { Prisma } from "../generated/prisma/client.ts";

export type Tx = Prisma.TransactionClient;
export const inTx = <T>(fn: (tx: Tx) => Promise<T>) => db.$transaction(fn, { maxWait: 8000, timeout: 20_000 });

/** Locks the load's row and gives the database's clock. Every change to a load, its auction or its bids goes through this. */
export async function lockLoad(tx: Tx, id: number): Promise<Date> {
  await tx.$queryRaw`SELECT id FROM fd_load WHERE id = ${id} FOR UPDATE`;
  const [r] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`; // read after the lock: the wait counts
  return new Date(r.now);
}

export const audit = (tx: Tx | typeof db, actor: string, action: string, reqNo = "", detail = "") =>
  tx.fdAudit.create({ data: { actor, action, reqNo, detail: detail.slice(0, 1000) } });
