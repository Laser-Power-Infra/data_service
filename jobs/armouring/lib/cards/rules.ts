// The MD's Card 1 rules (card1_rules_v4.json, guide v4 section 1.6). The database is the master once loaded: every change
// is a new version in card1_rules with who, when, why and the values it changed. Every value is checked here, and a
// machine or order the plant does not know is refused, so no value is ever typed into code.
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client.ts";
import seed from "../../prisma/data/card1_rules_v4.json" with { type: "json" };

const name = z.string().trim().min(1);
const rate = z.number().positive();
const short = z.string().regex(/^\d{3}$/, "an order's last 3 digits, e.g. 295");
const order = z.string().regex(/^P\d{2}\d?Y-\d{5}$/, "a production order, e.g. P726Y-00295");
const bigSmall = z.object({ big: rate, small: rate });
const note = z.string().optional();

const Machine = z.looseObject({
  seq: z.int().positive(), machine: name, s4Name: name, group: name, runs: z.string(), makes: z.string(), speedText: z.string(),
  feedText: z.string(), note: z.string(), orderWise: z.boolean(), workDaysFrom: z.array(name).optional(),
});

export const RulesSchema = z.looseObject({
  version: z.string(),
  machines: z.array(Machine).min(1),
  conductorRoute: z.array(z.looseObject({ machine: name, orders: z.array(short).optional(), htAll: z.boolean().optional(), sizeSqmm: z.number().positive().optional(), coreFirstOn: name.optional(), rate, note })),
  mdFirst: z.record(name, z.array(short)),
  insulationRoute: z.looseObject({
    "Extruder 22": z.looseObject({ rateBySize: z.array(z.object({ minSqmm: z.number().min(0), rate })).min(1), tonnesPerDay: z.record(name, rate) }),
    "Extruder 35": z.looseObject({ orders: z.array(short), rate, tonnesPerDay: z.record(name, rate) }),
    "Sioplas 4": z.looseObject({ rateByKv: z.record(z.string().regex(/^\d+$/), rate), haltDaysAtKvChange: z.int().min(0) }),
  }),
  htSequence: z.array(z.object({ seq: z.int().positive(), order, kv: z.int().positive() })),
  htDone: z.array(order),
  acsr: z.array(z.looseObject({ machine: name, order, seq: z.int().positive(), rate, note })),
  layingRoute: z.looseObject({
    "Laying 7": z.looseObject({ maxSizeSqmm: z.number().positive(), rate }),
    "Laying 5": z.looseObject({ ratesKmPerDay: z.object({ size300: rate, big: rate, small: rate }) }),
    wipCapKm: rate.nullable(), // null = no limit (MD rule 11-Dec-26, F)
  }),
  sheathRoute: z.looseObject({
    "Extruder 51": z.looseObject({ orders: z.array(short), innerRate: rate, outerRate: rate, tonnesPerDay: z.record(name, rate), hdpeNote: note }),
    "Extruder 52": z.looseObject({ innerRate: bigSmall, outerRate: bigSmall, tonnesPerDay: z.record(name, rate) }),
    // { first, max } until 11-Dec-26; MD rule 11-Dec-26 (E): { perArmourSizeKm } – inner-sheathed stock per armour size.
    innerStockTargetKm: z.union([z.object({ first: rate, max: rate }), z.looseObject({ perArmourSizeKm: rate })]),
  }),
  armouring: z.looseObject({ rate: bigSmall }),
  bigSmall: z.looseObject({ overrides: z.record(order, z.enum(["big", "small"])) }),
  limits: z.looseObject({
    completeBelow: z.number().min(0), minQty: z.number().min(0), horizonDays: z.int().positive().max(366), htConductorAheadCap: rate,
    layingAheadStopConductorKm: rate, layingAheadStopInsulationKm: rate, compoundMinDayWork: z.number().min(0), compoundMaxDaysBeforeSwitch: z.int().positive(),
    conductorWaitingCap: z.record(name, z.object({ b: rate, m: rate, s: rate })), conductorOwnCapCoresTimes: z.object({ b: rate, m: rate, s: rate }),
    insulatedClassCap: z.object({ b: rate, s: rate }).nullable() /* null = no limit (MD G) */, insulatedOwnCapCoresTimes: z.object({ b: rate, s: rate }),
    smallBalanceKm: z.number().min(0), minStageQty: z.number().min(0),
    // Text rules the planner reads its numbers from: "cores × 9 + 40 core km", "≥150 sq mm", "95 to <150 sq mm".
    mdFirstOwnCap: z.string().regex(/×\s*\d+(\.\d+)?\s*\+\s*\d+(\.\d+)?/, "write it as \"cores × 9 + 40 core km\""),
    sizeClass: z.object({ b: z.string().regex(/\d/), m: z.string().regex(/\d/), s: z.string() }),
  }),
  orderDecisions: z.array(z.object({
    order, plan: z.boolean().optional(), reason: z.string().trim().min(1),
    conductorSplit: z.array(z.object({ tag: name, firstCoreKm: rate.optional(), rest: z.boolean().optional() })).optional(),
  })),
  partyShort: z.record(z.string(), z.string()),
  cardFormat: z.looseObject({ action: name, rmAction: name, bottleneckCandidates: z.array(name).min(1), lowLoadDays: z.int().min(0) }),
});
export type Rules = z.infer<typeof RulesSchema>;
export type Change = { path: string; old: unknown; new: unknown };
export type RulesVersion = { version: number; rules: Rules; by: string; why: string; at: Date; changes: Change[] };

/** Every machine name the rules use must be one of its machine pages. */
function machineRefs(r: Rules): [string, string][] {
  return [
    ...r.conductorRoute.flatMap((c, i) => [[`conductorRoute.${i}.machine`, c.machine] as [string, string], ...(c.coreFirstOn ? [[`conductorRoute.${i}.coreFirstOn`, c.coreFirstOn] as [string, string]] : [])]),
    ...Object.keys(r.mdFirst).map((m) => [`mdFirst.${m}`, m] as [string, string]),
    ...r.acsr.map((a, i) => [`acsr.${i}.machine`, a.machine] as [string, string]),
    ...r.machines.flatMap((m) => (m.workDaysFrom ?? []).map((w) => [`machines.${m.machine}.workDaysFrom`, w] as [string, string])),
    ...r.cardFormat.bottleneckCandidates.map((m) => ["cardFormat.bottleneckCandidates", m] as [string, string]),
    ...Object.keys(r.limits.conductorWaitingCap).map((m) => [`limits.conductorWaitingCap.${m}`, m] as [string, string]),
  ];
}
/** Every order the rules name, full or as its last 3 digits. */
function orderRefs(r: Rules): string[] {
  return [
    ...r.conductorRoute.flatMap((c) => c.orders ?? []), ...Object.values(r.mdFirst).flat(), ...r.insulationRoute["Extruder 35"].orders,
    ...r.sheathRoute["Extruder 51"].orders, ...r.htSequence.map((h) => h.order), ...r.htDone, ...r.acsr.map((a) => a.order),
    ...r.orderDecisions.map((o) => o.order), ...Object.keys(r.bigSmall.overrides),
  ];
}
export const shortOf = (prodOrder: string) => prodOrder.slice(-3);

/**
 * Checks a rules document. `known` = the production orders the plant has (Club & Run and SFG). Orders already in
 * `before` stay allowed even when they have left the sources, so an old order does not block an unrelated change.
 */
export function checkRules(doc: unknown, known: Set<string>, before?: Rules): Rules {
  const parsed = RulesSchema.safeParse(doc);
  if (!parsed.success) throw new RulesError(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const r = parsed.data;
  const machines = new Set(r.machines.map((m) => m.machine));
  if (machines.size !== r.machines.length) throw new RulesError("machines: a machine is listed twice");
  const badMachine = machineRefs(r).find(([, m]) => !machines.has(m));
  if (badMachine) throw new RulesError(`${badMachine[0]}: unknown machine "${badMachine[1]}". Machines: ${[...machines].join(", ")}`);
  const shorts = new Set([...known].map(shortOf));
  const old = new Set(before ? orderRefs(before) : []);
  const badOrder = orderRefs(r).find((o) => !old.has(o) && !(o.length === 3 ? shorts.has(o) : known.has(o)));
  if (badOrder) throw new RulesError(`unknown order "${badOrder}": not in Club & Run or the SFG order lines`);
  return r;
}

export class RulesError extends Error {}

/** Inner-sheathed stock targets (first pass, then the most): MD rule 11-Dec-26 (E) gives one value per armour size. */
export const innerTargets = (t: Rules["sheathRoute"]["innerStockTargetKm"]) => ("perArmourSizeKm" in t ? { first: t.perArmourSizeKm, max: t.perArmourSizeKm } : t);

/** The rules in force. The first read loads card1_rules_v4.json as version 1. */
export async function latestRules(db: Pick<PrismaClient, "card1Rules">): Promise<RulesVersion> {
  let row = await db.card1Rules.findFirst({ orderBy: { version: "desc" } });
  if (!row) {
    await db.card1Rules.createMany({ data: [{ version: 1, rules: seed, by: "card1_rules_v4.json", why: "MD's rules file v4 of 26-Nov-2026, loaded once" }], skipDuplicates: true });
    row = await db.card1Rules.findFirstOrThrow({ orderBy: { version: "desc" } });
  }
  return { ...row, rules: RulesSchema.parse(row.rules), changes: row.changes as Change[] };
}

/** The orders the plant knows: Club & Run and SFG order lines. */
export async function knownOrders(db: Pick<PrismaClient, "kgpOrder" | "kgpOrderLine">) {
  const [o, l] = await Promise.all([db.kgpOrder.findMany({ select: { prodOrder: true } }), db.kgpOrderLine.findMany({ select: { prodOrder: true }, distinct: ["prodOrder"] })]);
  return new Set([...o, ...l].map((x) => x.prodOrder));
}

// ── edits: each returns the new document and what it changed ──

type Edit = (r: Rules, known: Set<string>) => { doc: unknown; changes: Change[] };
const clone = <T>(x: T): T => structuredClone(x);

/** One value at a dotted path, e.g. "limits.horizonDays" or "acsr.2.rate". The path must exist; its type is checked. */
export const changeValue = (path: string, value: unknown): Edit => (r) => {
  const keys = path.split(".").filter(Boolean);
  if (!keys.length) throw new RulesError("path is empty");
  const doc = clone(r) as Record<string, unknown>;
  let at: Record<string, unknown> = doc;
  for (const k of keys.slice(0, -1)) {
    if (at === null || typeof at !== "object" || !(k in at)) throw new RulesError(`no rule at "${path}"`);
    at = at[k] as Record<string, unknown>;
  }
  const last = keys[keys.length - 1];
  if (at === null || typeof at !== "object" || !(last in at)) throw new RulesError(`no rule at "${path}" (use list_card_rules to see the paths)`);
  const old = at[last];
  at[last] = value;
  return { doc, changes: [{ path, old, new: value }] };
};

/** Short form of an order the user gave in full or short. */
const toShort = (o: string) => (/^\d{1,3}$/.test(o.trim()) ? o.trim().padStart(3, "0") : shortOf(o.trim()));
const machineOf = (r: Rules, m: string) => {
  const found = r.machines.find((x) => x.machine.toLowerCase() === m.trim().toLowerCase());
  if (!found) throw new RulesError(`unknown machine "${m}". Machines: ${r.machines.map((x) => x.machine).join(", ")}`);
  return found.machine;
};
const fullIn = (list: string[], o: string) => list.find((x) => x === o.trim() || shortOf(x) === toShort(o));

/**
 * Run order on a machine. Skip 8 / Skip 10: the ACSR sequence; Sioplas 4 / MS-11: the HT sequence (both must name the
 * same orders, only reordered). Any other machine: its MD-first list (made first, in this order).
 */
export const setRunOrder = (machine: string, orders: string[]): Edit => (r) => {
  const m = machineOf(r, machine);
  const doc = clone(r);
  const acsr = doc.acsr.filter((a) => a.machine === m);
  const same = (have: string[]) => {
    const full = orders.map((o) => fullIn(have, o));
    if (full.some((f) => !f) || new Set(full).size !== have.length || full.length !== have.length)
      throw new RulesError(`${m} runs ${have.join(", ")}: give exactly these orders in the new order (to add or remove one, change the rule list itself)`);
    return full as string[];
  };
  if (acsr.length) {
    const old = acsr.toSorted((a, b) => a.seq - b.seq).map((a) => a.order);
    same(old).forEach((o, i) => (acsr.find((a) => a.order === o)!.seq = i + 1));
    return { doc, changes: [{ path: `acsr[${m}]`, old, new: same(old) }] };
  }
  if (m === "Sioplas 4" || m === "MS-11") {
    const old = doc.htSequence.toSorted((a, b) => a.seq - b.seq).map((h) => h.order);
    same(old).forEach((o, i) => (doc.htSequence.find((h) => h.order === o)!.seq = i + 1));
    return { doc, changes: [{ path: "htSequence", old, new: same(old) }] };
  }
  const list = orders.map(toShort);
  const old = doc.mdFirst[m] ?? [];
  if (list.length) doc.mdFirst[m] = list;
  else delete doc.mdFirst[m];
  return { doc, changes: [{ path: `mdFirst.${m}`, old, new: list }] };
};

/** The MD's decision on one order: plan it or not (with the reason), and its conductor split (Laser 298). */
export const setOrderDecision = (prodOrder: string, d: { plan: boolean; reason: string; conductorSplit?: { tag: string; firstCoreKm?: number; rest?: boolean }[] | null }): Edit => (r) => {
  const doc = clone(r);
  const i = doc.orderDecisions.findIndex((x) => x.order === prodOrder.trim());
  const old = i >= 0 ? doc.orderDecisions[i] : null;
  const split = d.conductorSplit === undefined ? old?.conductorSplit : (d.conductorSplit ?? undefined);
  const next = { order: prodOrder.trim(), plan: d.plan, reason: d.reason, ...(split ? { conductorSplit: split } : {}) };
  if (i >= 0) doc.orderDecisions[i] = next;
  else doc.orderDecisions.push(next);
  return { doc, changes: [{ path: `orderDecisions[${prodOrder.trim()}]`, old, new: next }] };
};

/** The orders a machine takes: Extruder 51 (sheathing), Extruder 35 (insulation), or a conductor machine with one route. */
export const setMachineOrders = (machine: string, orders: string[]): Edit => (r) => {
  const m = machineOf(r, machine);
  const doc = clone(r);
  const list = [...new Set(orders.map(toShort))];
  const target =
    m === "Extruder 51" ? doc.sheathRoute["Extruder 51"] : m === "Extruder 35" ? doc.insulationRoute["Extruder 35"] : (() => {
      const routes = doc.conductorRoute.filter((c) => c.machine === m && c.orders);
      if (routes.length !== 1) throw new RulesError(`${m} has ${routes.length} order lists in conductorRoute: change the one meant with change_card_rule (path conductorRoute.<n>.orders)`);
      return routes[0] as { orders: string[] };
    })();
  const old = target.orders;
  target.orders = list;
  return { doc, changes: [{ path: `${m} orders`, old, new: list }] };
};

/** Applies one edit to the rules in force and stores it as the next version. Two edits at once: the second is refused. */
export async function editRules(db: Pick<PrismaClient, "card1Rules" | "kgpOrder" | "kgpOrderLine">, edit: Edit, by: string, why: string): Promise<RulesVersion> {
  if (!why.trim()) throw new RulesError("give the reason for the change");
  const [cur, known] = await Promise.all([latestRules(db), knownOrders(db)]);
  const { doc, changes } = edit(cur.rules, known);
  const rules = checkRules(doc, known, cur.rules);
  try {
    const row = await db.card1Rules.create({ data: { version: cur.version + 1, rules: rules as object, by, why: why.trim(), changes: changes as object[] } });
    return { ...row, rules, changes };
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") throw new RulesError("the rules were changed by someone else at the same moment – read them again and retry");
    throw e;
  }
}

/** Rule notes that say "to confirm": they go on the cover's To-confirm list (guide 3, CardToConfirm). */
export function rulesToConfirm(r: Rules): string[] {
  const tc = (s?: string) => !!s && /to confirm/i.test(s);
  const notes = [
    ...r.conductorRoute.filter((c) => tc(c.note)).map((c) => `${c.machine}${c.orders ? ` (${c.orders.join(", ")}${c.sizeSqmm ? `, ${c.sizeSqmm} sq mm` : ""})` : ""}: ${c.note}`),
    ...r.acsr.filter((a) => tc(a.note)).map((a) => `${a.machine} ${a.order}: ${a.note}`),
    ...(tc(r.sheathRoute["Extruder 51"].hdpeNote) ? [`Extruder 51: ${r.sheathRoute["Extruder 51"].hdpeNote}`] : []),
  ];
  // A machine's speed text only when no note above already names that machine.
  return [...notes, ...r.machines.filter((m) => tc(m.speedText) && !notes.some((n) => n.startsWith(`${m.machine} `) || n.startsWith(`${m.machine}:`))).map((m) => `${m.machine}: ${m.speedText}`)];
}
