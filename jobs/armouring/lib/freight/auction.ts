import { db } from "../db.ts";
import { audit, inTx, lockLoad, type Tx } from "./core.ts";
import { AUCTION, extendedEnd, FreightError, ranking, REJECTED, rupees } from "./rules.ts";
import { bidLink, TEST_TRANSPORTER, whatsapp, type Message } from "./whatsapp.ts";

/** The auction, with its load row locked. */
async function lockAuction(tx: Tx, auctionId: number) {
  const a = await tx.fdAuction.findUnique({ where: { id: auctionId }, select: { loadId: true } });
  if (!a) throw new FreightError(404, "Auction not found.");
  const now = await lockLoad(tx, a.loadId);
  const auction = await tx.fdAuction.findUniqueOrThrow({ where: { id: auctionId }, include: { load: true, bids: true } });
  return { auction, now };
}

export interface StartInput { loadIds: number[]; transporterIds: number[]; startInMin?: number; gapMin?: number; durationMin?: number }

/** Starts one auction per load, `gapMin` apart, for the same transporters. Returns the invitations to send. */
export async function startAuctions(input: StartInput, actor: string) {
  const { startInMin = AUCTION.startInMin, gapMin = AUCTION.gapMin, durationMin = AUCTION.durationMin } = input;
  const loadIds = [...new Set(input.loadIds)].sort((a, b) => a - b); // one lock order, so two starts cannot block each other
  const test = (await whatsapp()).mode === "test"; // in test mode only our own number takes part, outside it never
  return inTx(async (tx) => {
    const transporters = await tx.fdTransporter.findMany({
      where: { id: { in: input.transporterIds }, name: test ? TEST_TRANSPORTER : { not: TEST_TRANSPORTER }, active: true, contacts: { some: { active: true } } },
      include: { contacts: { where: { active: true } } },
    });
    if (!transporters.length) throw new FreightError(400, "Choose at least one transporter with a mobile number.");
    const lines: string[] = [];
    for (const [i, id] of loadIds.entries()) {
      const now = await lockLoad(tx, id);
      const load = await tx.fdLoad.findUnique({ where: { id } });
      if (!load) throw new FreightError(404, "Load not found.");
      if (load.stage !== "NEW") throw new FreightError(409, `${load.reqNo} already has an auction.`);
      if (load.closedInSheet) throw new FreightError(409, `${load.reqNo} is closed in the truck requirement sheet.`);
      const startsAt = new Date(now.getTime() + (startInMin + gapMin * i) * 60_000);
      const endsAt = new Date(startsAt.getTime() + durationMin * 60_000);
      await tx.fdAuction.create({ data: { loadId: id, startsAt, endsAt, invites: { create: transporters.map((t) => ({ transporterId: t.id })) } } });
      await tx.fdLoad.update({ where: { id }, data: { stage: "LIVE", stageReason: "" } });
      await audit(tx, actor, "AUCTION_START", load.reqNo, `${transporters.length} transporters, ${durationMin} min`);
      const t = startsAt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
      lines.push(`- ${load.loading} to ${load.unloading || "(see address)"}, ${load.truckType}, ${load.trucksNeeded} truck, from ${t}`);
    }
    const text = `*Laser Group Freight Auction*\n${lines.length} load${lines.length > 1 ? "s" : ""} open for rates:\n${lines.join("\n")}\n\nGive your rate here: ${bidLink()}`;
    const messages: Message[] = transporters.flatMap((t) => t.contacts.map((c) => ({ mobile: c.mobile, text })));
    return { started: loadIds.length, invited: transporters.length, messages };
  });
}

export async function placeBid(input: { auctionId: number; transporterId: number; contactId: number; rate: number; trucks?: number }) {
  return inTx(async (tx) => {
    const { auction, now } = await lockAuction(tx, input.auctionId);
    const invited = await tx.fdInvite.findUnique({ where: { auctionId_transporterId: { auctionId: auction.id, transporterId: input.transporterId } } });
    if (!invited) throw new FreightError(404, "Auction not found.");
    if (auction.status !== "OPEN" || now >= auction.endsAt) throw new FreightError(409, "This auction is over.");
    if (now < auction.startsAt) throw new FreightError(409, "This auction has not started yet.");
    const trucks = input.trucks ?? auction.load.trucksNeeded;
    if (trucks > auction.load.trucksNeeded) throw new FreightError(400, `Trucks needed: ${auction.load.trucksNeeded}. You cannot offer more.`);
    const mine = ranking(auction.bids).find((b) => b.transporterId === input.transporterId);
    if (mine && input.rate >= mine.rate) throw new FreightError(409, `The new rate must be below ${rupees(mine.rate)}.`);
    const bid = await tx.fdBid.create({ data: { auctionId: auction.id, transporterId: input.transporterId, contactId: input.contactId, rate: input.rate, trucks, createdAt: now } });
    const endsAt = extendedEnd(now, auction.endsAt, auction.extensionCount);
    if (endsAt) await tx.fdAuction.update({ where: { id: auction.id }, data: { endsAt, extensionCount: { increment: 1 } } });
    return { rank: ranking([...auction.bids, bid]).findIndex((b) => b.transporterId === input.transporterId) + 1, endsAt: endsAt ?? auction.endsAt };
  });
}

/** Removes a transporter's bids from this auction (a typing mistake), so it can bid again at any rate. */
export const voidBid = (auctionId: number, transporterId: number, reason: string, actor: string) =>
  inTx(async (tx) => {
    const { auction, now } = await lockAuction(tx, auctionId);
    if (auction.load.stage !== "LIVE" && auction.load.stage !== "ALLOTMENT") throw new FreightError(409, "Bids can no longer be removed.");
    if (await tx.fdAllotment.count({ where: { loadId: auction.loadId, transporterId, cancelledAt: null } })) throw new FreightError(409, "This transporter is already allotted. Undo the allotment first.");
    const r = await tx.fdBid.updateMany({ where: { auctionId, transporterId, voidedAt: null }, data: { voidedAt: now, voidReason: reason } });
    if (!r.count) throw new FreightError(404, "Bid not found.");
    const t = await tx.fdTransporter.findUniqueOrThrow({ where: { id: transporterId } });
    await audit(tx, actor, "BID_REMOVE", auction.load.reqNo, `${t.name}: ${reason}`);
  });

/** The answer to an offer is no: it leaves the ranking, the next one becomes L1; with no offer left the load is free again. */
export const rejectOffer = (auctionId: number, transporterId: number, reason: string, actor: string) =>
  inTx(async (tx) => {
    const { auction, now } = await lockAuction(tx, auctionId);
    if (auction.load.stage !== "ALLOTMENT" || auction.status !== "CLOSED") throw new FreightError(409, "An offer is accepted or rejected after the auction has closed.");
    const given = await tx.fdAllotment.findMany({ where: { loadId: auction.loadId, cancelledAt: null }, select: { transporterId: true } });
    if (given.some((x) => x.transporterId === transporterId)) throw new FreightError(409, "This offer is already accepted. Undo it first.");
    const bids = ranking(auction.bids), bid = bids.find((b) => b.transporterId === transporterId);
    if (!bid) throw new FreightError(404, "Offer not found.");
    await tx.fdBid.updateMany({ where: { auctionId, transporterId, voidedAt: null }, data: { voidedAt: now, voidReason: `${REJECTED}: ${reason}` } });
    if (bids.length === 1) await tx.fdLoad.update({ where: { id: auction.loadId }, data: { stage: "NEW", stageReason: "Every offer was rejected" } });
    const t = await tx.fdTransporter.findUniqueOrThrow({ where: { id: transporterId } });
    await audit(tx, actor, "OFFER_REJECT", auction.load.reqNo, `${t.name} at ${rupees(bid.rate)}: ${reason}`);
  });

export const addTime = (auctionId: number, minutes: number, reason: string, actor: string) =>
  inTx(async (tx) => {
    const { auction, now } = await lockAuction(tx, auctionId);
    if (auction.status !== "OPEN" || now >= auction.endsAt) throw new FreightError(409, "This auction is over.");
    await tx.fdAuction.update({ where: { id: auctionId }, data: { endsAt: new Date(auction.endsAt.getTime() + minutes * 60_000) } });
    await audit(tx, actor, "AUCTION_ADD_TIME", auction.load.reqNo, `${minutes} min: ${reason}`);
  });

export const cancelAuction = (auctionId: number, reason: string, actor: string) =>
  inTx(async (tx) => {
    const { auction } = await lockAuction(tx, auctionId);
    if (auction.status !== "OPEN") throw new FreightError(409, "This auction is already closed.");
    await tx.fdAuction.update({ where: { id: auctionId }, data: { status: "CANCELLED", endReason: reason } });
    await tx.fdLoad.update({ where: { id: auction.loadId }, data: { stage: "NEW", stageReason: `Auction cancelled: ${reason}` } });
    await audit(tx, actor, "AUCTION_CANCEL", auction.load.reqNo, reason);
  });

export const wonText = (load: { loading: string; unloading: string }, trucks: number) =>
  `*Laser Group Freight Auction*\nYou have got the load: ${load.loading} to ${load.unloading}, ${trucks} truck.\nEnter the truck and driver number here: ${bidLink()}`;

/** False = nothing closed. The offers then wait for a person: nothing is accepted by itself (user, 17-Dec-26). */
async function close(tx: Tx, auctionId: number, actor: string, early: boolean): Promise<boolean> {
  const { auction, now } = await lockAuction(tx, auctionId);
  if (auction.status !== "OPEN") {
    if (early) throw new FreightError(409, "This auction is already closed.");
    return false;
  }
  if (!early && now < auction.endsAt) return false; // a late bid moved the end while we waited for the lock
  const bids = ranking(auction.bids);
  await tx.fdAuction.update({ where: { id: auctionId }, data: { status: "CLOSED", ...(now < auction.endsAt ? { endsAt: now } : {}) } });
  await tx.fdLoad.update({ where: { id: auction.loadId }, data: bids.length ? { stage: "ALLOTMENT", stageReason: "" } : { stage: "NEW", stageReason: "No bid came" } });
  await audit(tx, actor, "AUCTION_CLOSE", auction.load.reqNo, bids.length ? `${bids.length} transporters, lowest ${rupees(bids[0].rate)}` : "no bids");
  return true;
}

export const closeNow = (auctionId: number, actor: string) => inTx((tx) => close(tx, auctionId, actor, true));

/**
 * Closes every auction whose time is over. Vercel keeps no worker running, so each page and poll asks first; a bid after the
 * end is refused by the clock in any case, so nothing depends on when this runs.
 */
export async function closeDue(): Promise<number> {
  const due = await db.fdAuction.findMany({ where: { status: "OPEN", endsAt: { lte: new Date() } }, select: { id: true } });
  let n = 0;
  for (const a of due) if (await inTx((tx) => close(tx, a.id, "system", false))) n++;
  return n;
}
