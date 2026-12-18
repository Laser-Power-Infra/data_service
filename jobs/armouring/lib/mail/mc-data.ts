// MC mails for the pages: requests by thread with their status up to the production order, and the gap lists.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { plantToday } from "../club/load.ts";
import { mailUrl } from "./gmail.ts";
import { diRequests, notRequested } from "./di.ts";
import { mcRequests, mcsWithoutProdOrder, type McKind } from "./mc.ts";

const group = <T,>(rows: T[], k: (r: T) => string, v: (r: T) => string) => {
  const m = new Map<string, string[]>();
  for (const r of rows) if (k(r) && v(r)) m.set(k(r), [...new Set([...(m.get(k(r)) ?? []), v(r)])]);
  return m;
};

/** Every MC request from the mails, with its status, and the ERP MCs that have no production order yet. */
export async function loadMcGap(db: PrismaClient) {
  const today = new Date(`${plantToday()}T00:00:00Z`);
  const [mails, mcs, pos] = await Promise.all([
    db.mcMail.findMany({ where: { kind: { not: "other" }, topic: "mc" }, orderBy: { receivedAt: "asc" } }),
    db.salesMcLine.findMany({ select: { mcNo: true, contractNo: true, itemName: true, qty: true } }),
    db.salesProdOrder.findMany({ select: { prodOrder: true, mcNo: true } }),
  ]);
  const erpMcByContract = group(mcs, (m) => m.contractNo ?? "", (m) => m.mcNo);
  const prodOrdersByMc = group(pos, (p) => p.mcNo, (p) => p.prodOrder);
  const requests = mcRequests(mails.map((m) => ({ ...m, kind: m.kind as McKind })), erpMcByContract, prodOrdersByMc, today);
  const noProdOrder = mcsWithoutProdOrder(mcs, prodOrdersByMc).map((m) => ({ ...m, items: mcs.filter((x) => x.mcNo === m.mcNo).map((x) => x.itemName).filter(Boolean).join("; ") }));
  return { requests, noProdOrder, mailsRead: mails.length, lastMailAt: mails.at(-1)?.receivedAt ?? null, today };
}

/** The MC mails of one production order: through its MCs and their contracts (ERP), then the threads naming them. */
export async function mcMailsForOrder(db: PrismaClient, prodOrder: string) {
  const links = await db.salesProdOrder.findMany({ where: { prodOrder }, select: { mcNo: true, contractNo: true } });
  const mcNos = [...new Set(links.map((l) => l.mcNo).filter(Boolean))];
  const contractNos = [...new Set(links.map((l) => l.contractNo).filter(Boolean))];
  if (!mcNos.length && !contractNos.length) return [];
  const mails = await db.mcMail.findMany({
    where: { kind: { not: "other" }, topic: "mc", OR: [{ mcNos: { hasSome: mcNos } }, { contractNos: { hasSome: contractNos } }, { prodOrders: { has: prodOrder } }] },
    orderBy: { receivedAt: "asc" },
  });
  return mails.map((m) => ({ id: m.id, at: m.receivedAt, kind: m.kind, sender: m.sender, subject: m.subject, contractNos: m.contractNos, mcNos: m.mcNos, url: mailUrl(m.gmailId) }));
}

/** MC requests naming a contract, for the ordered item page. */
export async function mcRequestsForContract(db: PrismaClient, contractNo: string) {
  const { requests } = await loadMcGap(db);
  return requests.filter((r) => r.contractNos.includes(contractNo));
}

/** DI requests from the mailbox with their two approvals, and inspections with DI pending that no mail asked a DI for. */
export async function loadDiGap(db: PrismaClient) {
  const today = new Date(`${plantToday()}T00:00:00Z`);
  const [mails, inspections, mcs, lines] = await Promise.all([
    db.mcMail.findMany({ where: { kind: { not: "other" }, topic: "di" }, orderBy: { receivedAt: "asc" } }),
    db.salesInspection.findMany({ where: { qtyDiPending: { gt: 0 } } }),
    db.salesMcLine.findMany({ select: { mcNo: true, contractNo: true } }),
    db.salesContractLine.findMany({ select: { contractNo: true, qtyInspected: true, qtyDi: true } }),
  ]);
  const contractOfMc = new Map(mcs.filter((m) => m.contractNo).map((m) => [m.mcNo, m.contractNo!]));
  const pending = inspections.map((i) => ({ inspectionNo: i.inspectionNo, offerNo: i.offerNo, mcNo: i.mcNo, contractNo: i.mcNo ? (contractOfMc.get(i.mcNo) ?? null) : null, itemCode: i.itemCode, qtyDiPending: i.qtyDiPending, inspectionDate: i.inspectionDate }));
  const diPendingContracts = new Set(lines.filter((l) => l.qtyInspected > l.qtyDi + 1e-6).map((l) => l.contractNo));
  const requests = diRequests(mails.map((m) => ({ ...m, kind: m.kind as McKind })), new Set(pending.map((p) => p.inspectionNo)), diPendingContracts, today);
  return { requests, notRequested: notRequested(pending, requests), mailsRead: mails.length, lastMailAt: mails.at(-1)?.receivedAt ?? null };
}
