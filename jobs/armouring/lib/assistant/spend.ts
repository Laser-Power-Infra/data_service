// The app's monthly AI limit covers everything that calls Claude: the assistant, order-mail reading (phase 1b) and
// photo reading (phase 2, every plant). One check, so no part can spend past the cap the admin set.
import { db, dbFor } from "../db.ts";
import { PLANTS, type PlantId } from "../plants.ts";
import { aiBudget } from "./ai.ts";

export async function aiSpendOver(now = new Date()) {
  const { spent, cap } = await aiBudget();
  const month = new Date(`${new Date(now.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 7)}-01T00:00:00+05:30`);
  const [mails, ...photos] = await Promise.all([
    db.orderMail.aggregate({ where: { readAt: { gte: month }, costUsd: { not: null } }, _sum: { costUsd: true } }),
    ...(Object.keys(PLANTS) as PlantId[]).map((p) => dbFor(p).factoryPhoto.aggregate({ where: { takenAt: { gte: month }, ocrCostUsd: { not: null } }, _sum: { ocrCostUsd: true } })),
  ]);
  const total = spent + (mails._sum.costUsd ?? 0) + photos.reduce((a, p) => a + (p._sum.ocrCostUsd ?? 0), 0);
  return total >= cap;
}
