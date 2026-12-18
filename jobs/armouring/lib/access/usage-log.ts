import { db } from "../db.ts";
import type { PrismaClient } from "../generated/prisma/client.ts";
import { usageRow, type UsageEntry, type UsageWho } from "./usage.ts";

// Writes the usage log (lib/access/usage.ts). Always to the company-wide tables (like users), whichever plant the page is for.
// Never throws: a failed log line is reported in the server log and the page or change goes on.

type UsageClient = Pick<PrismaClient, "usageLog">;

/** Adds one or more rows: one per entry, all for the same person. */
export async function logUsage(who: UsageWho | string, entries: UsageEntry | UsageEntry[], client: UsageClient = db): Promise<void> {
  const list = Array.isArray(entries) ? entries : [entries];
  if (!list.length) return;
  try {
    await client.usageLog.createMany({ data: list.map((e) => usageRow(who, e)) });
  } catch (e) {
    console.error("[usage] could not log", list[0]?.kind, list[0]?.screen, e);
  }
}
