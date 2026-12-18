import { wonText } from "./auction.ts";
import { audit, inTx, lockLoad, type Tx } from "./core.ts";
import { cleanMobile, cleanTruckNo, FreightError, ranking, rupees } from "./rules.ts";
import type { Message } from "./whatsapp.ts";

async function locked(tx: Tx, loadId: number) {
  await lockLoad(tx, loadId);
  const load = await tx.fdLoad.findUnique({
    where: { id: loadId },
    include: {
      allotments: { where: { cancelledAt: null }, include: { placements: true, transporter: true, fo: true } },
      auctions: { orderBy: { id: "desc" }, take: 1, include: { bids: true } },
    },
  });
  if (!load) throw new FreightError(404, "Load not found.");
  return load;
}

/** The load of an allotment, locked, and the allotment when it still stands. */
async function lockedAllotment(tx: Tx, allotmentId: number) {
  const row = await tx.fdAllotment.findUnique({ where: { id: allotmentId } });
  if (!row) throw new FreightError(404, "Allotment not found.");
  const load = await locked(tx, row.loadId);
  return { load, a: load.allotments.find((x) => x.id === allotmentId) };
}

export const allot = (input: { loadId: number; transporterId: number; trucks: number; rate: number; reason?: string }, actor: string): Promise<Message[]> =>
  inTx(async (tx) => {
    const load = await locked(tx, input.loadId);
    if (load.stage !== "ALLOTMENT") throw new FreightError(409, "This load cannot be allotted now.");
    const left = load.trucksNeeded - load.allotments.reduce((n, a) => n + a.trucks, 0);
    if (input.trucks > left) throw new FreightError(409, `Trucks left to allot: ${left}.`);
    if (load.allotments.some((a) => a.transporterId === input.transporterId)) throw new FreightError(409, "This transporter is already allotted.");
    const bids = ranking(load.auctions[0]?.bids ?? []);
    const bid = bids.find((b) => b.transporterId === input.transporterId);
    if (!bid) throw new FreightError(400, "This transporter did not bid.");
    // L1 among those without trucks yet, so splitting in rank order needs no explanation.
    const next = bids.find((b) => !load.allotments.some((a) => a.transporterId === b.transporterId));
    const reason = input.reason?.trim() ?? "";
    if ((next?.transporterId !== input.transporterId || bid.rate !== input.rate) && !reason) throw new FreightError(400, "Not the lowest bid, or the rate is changed: write the reason.");
    const t = await tx.fdTransporter.findUniqueOrThrow({ where: { id: input.transporterId }, include: { contacts: { where: { active: true } } } });
    await tx.fdAllotment.create({ data: { loadId: load.id, transporterId: t.id, trucks: input.trucks, rate: input.rate, reason, confirmedBy: actor } });
    await audit(tx, actor, "ALLOT", load.reqNo, `${t.name}, ${input.trucks} truck at ${rupees(input.rate)}${reason ? `: ${reason}` : ""}`);
    return t.contacts.map((c) => ({ mobile: c.mobile, text: wonText(load, input.trucks) }));
  });

export const undoAllot = (allotmentId: number, reason: string, actor: string) =>
  inTx(async (tx) => {
    const { load, a } = await lockedAllotment(tx, allotmentId);
    if (!a) throw new FreightError(409, "This allotment is already undone.");
    if (a.foId) throw new FreightError(409, "The FO is made: the allotment can no longer be undone.");
    await tx.fdAllotment.update({ where: { id: a.id }, data: { cancelledAt: new Date(), reason } });
    await audit(tx, actor, "ALLOT_UNDO", load.reqNo, `${a.transporter.name}: ${reason}`);
  });

/** Moves the load on when every truck has an FO, and then when every truck number is in. */
async function advance(tx: Tx, loadId: number) {
  const load = await locked(tx, loadId);
  const given = load.allotments.reduce((n, a) => n + a.trucks, 0);
  const placed = load.allotments.reduce((n, a) => n + a.placements.length, 0);
  const allFo = given === load.trucksNeeded && load.allotments.every((a) => a.foId);
  const stage = !allFo ? "ALLOTMENT" : placed >= load.trucksNeeded ? "DONE" : "FO_TRUCK";
  if (stage !== load.stage) await tx.fdLoad.update({ where: { id: loadId }, data: { stage } });
  return stage;
}

export const saveFo = (allotmentId: number, foNo: string, actor: string) =>
  inTx(async (tx) => {
    const no = foNo.trim().toUpperCase();
    const { load, a } = await lockedAllotment(tx, allotmentId);
    if (!a || !["ALLOTMENT", "FO_TRUCK"].includes(load.stage)) throw new FreightError(409, "An FO cannot be saved on this load now.");
    await tx.fdFo.createMany({ data: [{ companyCode: load.companyCode, foNo: no, transporterId: a.transporterId }], skipDuplicates: true });
    const fo = await tx.fdFo.findUniqueOrThrow({ where: { companyCode_foNo: { companyCode: load.companyCode, foNo: no } } });
    if (fo.transporterId !== a.transporterId) throw new FreightError(409, `${no} is another transporter's FO.`);
    await tx.fdAllotment.update({ where: { id: a.id }, data: { foId: fo.id } });
    await audit(tx, actor, a.fo ? "FO_CHANGE" : "FO_SAVE", load.reqNo, a.fo ? `${a.fo.foNo} to ${no}` : no);
    return advance(tx, load.id);
  });

/** `transporterId` is set when a transporter enters the truck, so it can only fill its own allotment. */
export async function addTruck(input: { allotmentId: number; truckNo: string; driverMobile: string; transporterId?: number }, actor: string) {
  const truckNo = cleanTruckNo(input.truckNo);
  const driverMobile = cleanMobile(input.driverMobile);
  if (!truckNo) throw new FreightError(400, "Write the truck number correctly, for example WB37G6964.");
  if (!driverMobile) throw new FreightError(400, "Write the driver's 10-digit mobile number.");
  return inTx(async (tx) => {
    const { load, a } = await lockedAllotment(tx, input.allotmentId);
    if (input.transporterId && a?.transporterId !== input.transporterId) throw new FreightError(404, "Load not found.");
    if (!a || !["ALLOTMENT", "FO_TRUCK"].includes(load.stage)) throw new FreightError(409, "A truck cannot be added to this load now.");
    if (a.placements.some((p) => p.truckNo === truckNo)) throw new FreightError(409, "This truck is already added.");
    if (a.placements.length >= a.trucks) throw new FreightError(409, "Every truck number is already in.");
    await tx.fdTruck.create({ data: { allotmentId: a.id, truckNo, driverMobile, enteredBy: actor } });
    await audit(tx, actor, "TRUCK_ADD", load.reqNo, truckNo);
    return advance(tx, load.id);
  });
}

export const removeTruck = (placementId: number, reason: string, actor: string) =>
  inTx(async (tx) => {
    const p = await tx.fdTruck.findUnique({ where: { id: placementId }, include: { allotment: true } });
    if (!p) throw new FreightError(404, "Truck not found.");
    const load = await locked(tx, p.allotment.loadId);
    if (load.stage === "CANCELLED") throw new FreightError(409, "This load is cancelled.");
    await tx.fdTruck.deleteMany({ where: { id: placementId } });
    await audit(tx, actor, "TRUCK_REMOVE", load.reqNo, `${p.truckNo} (${p.driverMobile}): ${reason}`);
    return advance(tx, load.id);
  });

export const cancelLoad = (loadId: number, reason: string, actor: string) =>
  inTx(async (tx) => {
    const load = await locked(tx, loadId);
    if (["DONE", "CANCELLED"].includes(load.stage)) throw new FreightError(409, "This load is already closed.");
    await tx.fdAuction.updateMany({ where: { loadId, status: "OPEN" }, data: { status: "CANCELLED", endReason: reason } });
    await tx.fdLoad.update({ where: { id: loadId }, data: { stage: "CANCELLED", stageReason: reason } });
    await audit(tx, actor, "LOAD_CANCEL", load.reqNo, reason);
  });

export const clearSheetNotice = (loadId: number, actor: string) =>
  inTx(async (tx) => {
    const load = await locked(tx, loadId);
    await tx.fdLoad.update({ where: { id: loadId }, data: { sheetChanged: false } });
    await audit(tx, actor, "SHEET_CHANGE_SEEN", load.reqNo);
  });
