// What Parts 10–15 read for one card issue: the issue's jobs and header (the 8 cards' data), the rules version the card
// was planned with (for the `parts` defaults), and the SFG pull the card was planned from (source snapshot: Part 13 BOM codes, Part 14 orders, Part 15 FG drums).
import type { PrismaClient } from "../../generated/prisma/client.ts";
import type { Card5Data } from "../v5/data.ts";
import { istStamp } from "../v5/data.ts";
import type { SnapshotData } from "../snapshot.ts";
import { partDefaults } from "./defaults.ts";
import type { PartInput } from "./render.ts";

type Db = Pick<PrismaClient, "cardIssue" | "sourceSnapshot" | "card1Rules">;

export async function loadPartInput(db: Db, data: Card5Data): Promise<PartInput> {
  const row = await db.cardIssue.findUnique({ where: { id: data.issue.id }, select: { rev: true, snapshotId: true, rulesVersion: true } });
  const rules = row?.rulesVersion
    ? await db.card1Rules.findFirst({ where: { version: row.rulesVersion } })
    : await db.card1Rules.findFirst({ orderBy: { version: "desc" } });
  let tables: PartInput["tables"] = null;
  let sfgAt: string | null = data.readAt.sfg;
  if (row?.snapshotId) {
    const snap = await db.sourceSnapshot.findUnique({ where: { id: row.snapshotId } });
    const t = (snap?.data as SnapshotData | null)?.tables;
    if (t) tables = { sfgOrders: t.sfgOrders ?? [], lines: t.lines ?? [], drums: t.drums ?? [], bom: t.bom ?? [] };
    if (snap) sfgAt = istStamp(snap.takenAt);
  }
  const { issue } = data;
  const withdrawn = issue.checks?.withdrawn ? `WITHDRAWN – ${issue.checks.withdrawn.why}` : null;
  return {
    header: { cardNo: issue.cardNo, issueDate: issue.issueDate, rev: row?.rev ?? 0, dataTime: data.readAt.club, d0: issue.d0, periodEnd: issue.periodEnd, watermark: withdrawn ?? (issue.review ? "FOR REVIEW PURPOSE ONLY" : null) },
    defaults: partDefaults(rules?.rules ?? null),
    jobs: data.jobs,
    men: data.men,
    tables,
    sfgAt,
  };
}
