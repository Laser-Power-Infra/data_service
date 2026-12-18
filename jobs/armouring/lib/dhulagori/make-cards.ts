// Makes a Poly Park card issue from the HT plan as it stands now (the plan the /dhulagori/ht-plan page shows), and puts
// the sheet's lots into the plant's Club & Run tables. Used by the cards' "New version" button for Poly Park and by
// `npm run cards:polypark`. The Kharagpur cards and their templates are untouched (Puja, 12-Dec-26).
import type { PrismaClient } from "../generated/prisma/client.ts";
import { storePpCardIssue } from "./cards.ts";
import { loadHtPlan } from "./ht-load.ts";
import { mirrorSheetLots, PP_HT_LOTS, syncLotSheet, type SheetLots } from "./lot-sheet.ts";
import { PP_SERIES } from "./club-sync.ts";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-12T13:20:00Z" → "12-Dec-26 18:50" (IST), as the cards print a read time. */
export function istText(iso: string) {
  const d = new Date(new Date(iso).getTime() + 330 * 60_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}-${MON[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(2)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/**
 * `d0`: first plan day; by default the plant's today. `at`: plan from the SFG read in force then. `force`: a new version
 * even when the plan is unchanged (the New version button: the user may want the latest SFG read on the cards).
 */
export async function makePpCards(db: PrismaClient, by: string, d0?: string, { at, force = false }: { at?: Date; force?: boolean } = {}) {
  // A5: the lots are read fresh from the Club & Run working sheet for every new version (MD 15-Dec-26); a failed read
  // keeps the lots read last.
  await syncLotSheet(db, PP_SERIES);
  const sheet = (await db.setting.findUnique({ where: { key: PP_HT_LOTS } }))?.value as SheetLots | undefined;
  const club = sheet?.readAt ? await mirrorSheetLots(db, sheet) : null;
  const ht = await loadHtPlan(new Date(), d0, at);
  if (!ht.plan || !ht.input) throw new Error(at ? "No Poly Park SFG data stored at or before that time: pick a later time." : "No Poly Park HT input yet: run npm run sync:polypark on the LAN first");
  const issue = await storePpCardIssue(db, ht.plan, ht.input, by, sheet?.readAt ? istText(sheet.readAt) : null, force);
  return { issue, club };
}
