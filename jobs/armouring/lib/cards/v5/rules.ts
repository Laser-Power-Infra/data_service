// The 8 cards' rule values (kgp_cards_v5_rules.json, "R2"; guides v1 section 2). Stored in the c5_* tables and replaced
// whole on each new version; the first read seeds them from the file.
import type { PrismaClient } from "../../generated/prisma/client.ts";
import seed from "../../../prisma/data/kgp_cards_v5_rules.json" with { type: "json" };

type Db = Pick<PrismaClient, "$transaction" | "c5Section" | "c5Machine" | "c5MachineRate" | "c5Label" | "c5ActionOwner" | "c5ReasonCode" | "c5ToConfirm" | "c5OrderReason">;
type File = typeof seed;

export type R2 = {
  version: string;
  sections: { seq: number; section: string; groups: string[]; cardNo: number; fileKey: string; title: string; head: string; supervisors: string }[];
  machines: { seq: number; machine: string; grp: string; section: string; shift: string; feedFromIfNoJobs: string[]; inspection: string | null }[];
  rates: { machine: string; seq: number; condition: string; value: string; unit: string }[];
  /** Label of a code: "feed:STOCK", "action:CONFIRM", "by:RUN_JOBS", "page:Summary", "load:LOW", "format:lowLoadDays", "colour:primary". */
  label: Map<string, string>;
  owners: Map<string, string>;
  reasons: Map<string, string>;
  toConfirm: { seq: number; machine: string; orderRef: string; field: string; valueUsed: string; who: string }[];
  orderReasons: Map<string, { reasonCode: string; stagesText: string | null }>;
};

const labelRows = (f: File) => [
  { key: "version", label: f.version },
  ...f.feedSources.map((x) => ({ key: `feed:${x.code}`, label: x.label })),
  ...f.loadStatus.map((x) => ({ key: `load:${x.code}`, label: x.label })),
  ...Object.entries(f.actionLabels).map(([k, v]) => ({ key: `action:${k}`, label: v })),
  ...Object.entries(f.actionBy).map(([k, v]) => ({ key: `by:${k}`, label: v })),
  ...Object.entries(f.pageLabels).map(([k, v]) => ({ key: `page:${k}`, label: v })),
  ...Object.entries(f.partFor).map(([k, v]) => ({ key: `for:${k}`, label: v })),
  ...Object.entries(f.cardFormat).map(([k, v]) => ({ key: `format:${k}`, label: String(v) })),
  ...Object.entries(f.colours).map(([k, v]) => ({ key: `colour:${k}`, label: v })),
];

/** Replaces every c5_* table with one rules file. */
export async function seedR2(db: Db, f: File = seed) {
  await db.$transaction([
    db.c5Section.deleteMany(), db.c5Machine.deleteMany(), db.c5MachineRate.deleteMany(), db.c5Label.deleteMany(),
    db.c5ActionOwner.deleteMany(), db.c5ReasonCode.deleteMany(), db.c5ToConfirm.deleteMany(), db.c5OrderReason.deleteMany(),
    db.c5Section.createMany({ data: f.sections }),
    db.c5Machine.createMany({ data: f.machines.map(({ group, ...m }) => ({ ...m, grp: group })) }),
    db.c5MachineRate.createMany({ data: f.machineRates }),
    db.c5Label.createMany({ data: labelRows(f) }),
    db.c5ActionOwner.createMany({ data: Object.entries(f.actionOwners).map(([action, who]) => ({ action, who })) }),
    db.c5ReasonCode.createMany({ data: f.reasonCodes }),
    db.c5ToConfirm.createMany({ data: f.toConfirm }),
    db.c5OrderReason.createMany({ data: f.orderDecisionReasonCodes.map((o) => ({ prodOrder: o.prodOrder, reasonCode: o.reasonCode, stagesText: (o as { stagesText?: string }).stagesText ?? null })) }),
  ]);
}

/** "cards-v5.8" → [5, 8]; anything else → null. */
export const ruleSetNo = (v: string | null | undefined) => {
  const m = /^cards-v(\d+)\.(\d+)$/.exec(v ?? "");
  return m ? [Number(m[1]), Number(m[2])] : null;
};
/** -1 / 0 / 1: rule set a older than / same as / newer than b (an unreadable version counts as oldest). */
export function compareRuleSets(a: string | null | undefined, b: string | null | undefined) {
  const x = ruleSetNo(a) ?? [-1, -1];
  const y = ruleSetNo(b) ?? [-1, -1];
  return Math.sign(x[0] - y[0] || x[1] - y[1]);
}
/** The rule set this build of the app carries (prisma/data/kgp_cards_v5_rules.json). */
export const APP_RULE_SET = seed.version;

/**
 * Card No. 9 (11-Dec-26) was built on cards-v5.7 ten seconds before the v5.8 deploy went live: the old build saw a
 * different version in the tables and seeded its own older file over v5.8. A new card must never be planned on an older
 * rule set than the one in force: throws when the tables hold a newer rule set than this build of the app.
 */
export async function assertLatestRuleSet(db: Pick<PrismaClient, "c5Label">) {
  const inForce = (await db.c5Label.findUnique({ where: { key: "version" } }))?.label ?? null;
  if (compareRuleSets(inForce, APP_RULE_SET) > 0)
    throw new Error(`Cards not built: rule set ${inForce} is in force but this build of the app has ${APP_RULE_SET} (a newer version of the app is still deploying) – try again in a few minutes`);
  return inForce;
}

/** The rules in force; seeds the tables from the file on the first read and when the file has a newer version – never an older one. */
export async function loadR2(db: Db): Promise<R2> {
  const inForce = (await db.c5Label.findUnique({ where: { key: "version" } }))?.label ?? null;
  if (compareRuleSets(seed.version, inForce) > 0) await seedR2(db);
  const [sections, machines, rates, labels, owners, reasons, toConfirm, orderReasons] = await Promise.all([
    db.c5Section.findMany({ orderBy: { seq: "asc" } }),
    db.c5Machine.findMany({ orderBy: { seq: "asc" } }),
    db.c5MachineRate.findMany({ orderBy: [{ machine: "asc" }, { seq: "asc" }] }),
    db.c5Label.findMany(),
    db.c5ActionOwner.findMany(),
    db.c5ReasonCode.findMany(),
    db.c5ToConfirm.findMany({ orderBy: { seq: "asc" } }),
    db.c5OrderReason.findMany(),
  ]);
  const label = new Map(labels.map((l) => [l.key, l.label]));
  return {
    version: label.get("version") ?? "",
    sections, machines, rates: rates.map(({ machine, seq, condition, value, unit }) => ({ machine, seq, condition, value, unit })), label, toConfirm,
    owners: new Map(owners.map((o) => [o.action, o.who])),
    reasons: new Map(reasons.map((r) => [r.code, r.label])),
    orderReasons: new Map(orderReasons.map((o) => [o.prodOrder, { reasonCode: o.reasonCode, stagesText: o.stagesText }])),
  };
}

/** R2 as plain JSON (its Maps as [key, value] lists), to store with a card version. */
export const r2ToJson = (r: R2) => ({ ...r, label: [...r.label], owners: [...r.owners], reasons: [...r.reasons], orderReasons: [...r.orderReasons] });
export type R2Json = ReturnType<typeof r2ToJson>;
export const r2FromJson = (j: R2Json): R2 => ({ ...j, label: new Map(j.label), owners: new Map(j.owners), reasons: new Map(j.reasons), orderReasons: new Map(j.orderReasons) });

/** R2 straight from the file, for the planner's tests and scripts that have no database. */
export function r2FromFile(f: File = seed): R2 {
  const label = new Map(labelRows(f).map((l) => [l.key, l.label]));
  return {
    version: f.version, sections: f.sections, machines: f.machines.map(({ group, ...m }) => ({ ...m, grp: group })), rates: f.machineRates, label, toConfirm: f.toConfirm,
    owners: new Map(Object.entries(f.actionOwners)), reasons: new Map(f.reasonCodes.map((r) => [r.code, r.label])),
    orderReasons: new Map(f.orderDecisionReasonCodes.map((o) => [o.prodOrder, { reasonCode: o.reasonCode, stagesText: (o as { stagesText?: string }).stagesText ?? null }])),
  };
}
