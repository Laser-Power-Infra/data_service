// Phase 3: what the Cut-section screens read. Server only.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { lotVerdict, stageLabel, type Check } from "./sampling.ts";

export const insulationOf = (standard: string) => (standard === "IS 7098-1" ? "XLPE" : standard === "IS 1554-1" ? "PVC" : null);

/** Checks of a standard, edition and stage that apply to its insulation. */
export async function checksFor(db: PrismaClient, standard: string, edition: string, stage: string): Promise<Check[]> {
  const ins = insulationOf(standard);
  const rows = await db.isCheck.findMany({ where: { standard, edition, stage, active: true }, orderBy: [{ seq: "asc" }, { id: "asc" }] });
  return rows.filter((c) => !c.onlyFor || c.onlyFor === ins);
}

/** Club & Run lots to sample, with their cable and insulation (from the lot's orders). */
export async function lotOptions(db: PrismaClient) {
  const [lots, orders] = await Promise.all([db.kgpLot.findMany({ orderBy: { runOrder: "asc" }, select: { lotNo: true, whatClubbed: true } }), db.kgpOrder.findMany({ where: { lotNo: { not: null } }, select: { lotNo: true, insulation: true, cable: true } })]);
  return lots.map((l) => {
    const mine = orders.filter((o) => o.lotNo === l.lotNo);
    return { lotNo: l.lotNo, label: l.whatClubbed ?? mine[0]?.cable ?? "", insulation: mine.find((o) => o.insulation)?.insulation ?? null };
  });
}

async function verdicts(db: PrismaClient, lots: { id: number; standard: string; edition: string; stage: string; picked: number[]; accept: number }[]) {
  const readings = lots.length ? await db.cutSample.findMany({ where: { stageLotId: { in: lots.map((l) => l.id) } }, select: { stageLotId: true, drumNo: true, checkId: true, pass: true } }) : [];
  const checkCache = new Map<string, number[]>();
  const out = new Map<number, ReturnType<typeof lotVerdict>>();
  for (const l of lots) {
    const k = `${l.standard}|${l.edition}|${l.stage}`;
    if (!checkCache.has(k)) checkCache.set(k, (await checksFor(db, l.standard, l.edition, l.stage)).map((c) => c.id));
    out.set(l.id, lotVerdict(l, checkCache.get(k)!, readings.filter((r) => r.stageLotId === l.id)));
  }
  return out;
}

export async function loadStageLots(db: PrismaClient) {
  const lots = await db.stageLot.findMany({ orderBy: { startedAt: "desc" }, take: 1000 });
  const v = await verdicts(db, lots);
  return lots.map((l) => {
    const x = v.get(l.id)!;
    return { id: String(l.id), lotNo: l.lotNo, stage: stageLabel(l.stage), standard: `${l.standard}:${l.edition}`, drums: l.drums, sample: l.sample, accept: l.accept, sampled: `${x.sampled} of ${l.sample}`, defective: x.defective, status: x.status, started: l.startedAt.toISOString().slice(0, 10), startedBy: l.startedBy };
  });
}

export async function loadStageLot(db: PrismaClient, id: number) {
  const lot = await db.stageLot.findUnique({ where: { id }, include: { samples: true } });
  if (!lot) return null;
  const [checks, orders] = await Promise.all([checksFor(db, lot.standard, lot.edition, lot.stage), db.kgpOrder.findMany({ where: { lotNo: lot.lotNo }, select: { prodOrder: true, cable: true, party: true }, orderBy: { prodOrder: "asc" } })]);
  const verdict = lotVerdict(lot, checks.map((c) => c.id), lot.samples);
  return { lot, checks, orders, verdict, limits: (lot.limits ?? {}) as Record<string, number> };
}

/** Sampling of an order's lot at one stage, for the order page. */
export async function samplingForOrder(db: PrismaClient, lotNo: string | null) {
  if (!lotNo) return [];
  const lots = await db.stageLot.findMany({ where: { lotNo } });
  const v = await verdicts(db, lots);
  return lots.map((l) => ({ id: l.id, stage: l.stage, ...v.get(l.id)!, sample: l.sample, accept: l.accept, edition: `${l.standard}:${l.edition}` }));
}
