// The Poly Park sync, from the remote SFG Data API (SFG_DATA_API_URL): Club & Run orders, conductor jobs, the HT plan
// input, the Club & Run lot sheet and the Kharagpur transfers. Run by `npm run sync:polypark` and by "Sync now" on
// Dhulagori's Connectors page, the same logic (user, 15-Dec-26). `cards`: a new card version when the plan changed.
import type { PrismaClient } from "../generated/prisma/client.ts";
import type { Clone } from "../cards/clone.ts";
import { syncPolyParkClub, PP_SERIES } from "./club-sync.ts";
import { htInputFromClone, storeHtInput } from "./ht-plan.ts";
import { mirrorSheetLots, PP_HT_LOTS, syncLotSheet, type SheetLots } from "./lot-sheet.ts";
import { syncKgpTransfers } from "./kgp-transfers.ts";
import { makePpCards } from "./make-cards.ts";
import { latestConductorRules, polyParkConductorJobs, routeJobs, storeConductorJobs } from "./conductor-rules.ts";

export async function syncPolyPark(db: PrismaClient, c: Clone, { cards = false }: { cards?: boolean } = {}) {
  const club = await syncPolyParkClub(db, c);
  // Open conductor jobs for the conductor machine rules (MD 09-Dec-26); machines are worked out when shown.
  const jobs = polyParkConductorJobs(c);
  await storeConductorJobs(db, jobs, c.pulledAt);
  const routed = routeJobs(jobs, await latestConductorRules(db));
  // HT cable plan input (MD rules 12-Dec-26, A2): the stage balances, HODs and BOMs of this fresh SFG read.
  const ht = htInputFromClone(c);
  await storeHtInput(db, ht);
  // A5: the lots of the Club & Run working sheet (read only), then Kharagpur HT core sent by transfer challan.
  const lotSheet = await syncLotSheet(db, PP_SERIES);
  const kgpTransfers = await syncKgpTransfers(db);
  // Poly Park cards and Club & Run lots from the fresh plan; without cards, the sheet's lots still go into Club & Run.
  let made: Awaited<ReturnType<typeof makePpCards>> | null = null;
  if (cards) made = await makePpCards(db, "sync:polypark");
  else {
    const sheet = (await db.setting.findUnique({ where: { key: PP_HT_LOTS } }))?.value as SheetLots | undefined;
    if (sheet?.readAt) await mirrorSheetLots(db, sheet);
  }
  return {
    club, htOrders: ht.orders.length, lotSheet, kgpTransfers,
    cards: made ? (made.issue ?? "plan unchanged") : "not made",
    conductorJobs: jobs.length, byCode: Object.fromEntries([...Map.groupBy(routed, (j) => j.machine ?? j.code ?? "?")].map(([k, v]) => [k, v.length])),
  };
}
