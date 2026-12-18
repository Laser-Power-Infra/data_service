// Poly Park (Dhulagarh) conductor machine rules (MD instruction, 09-Dec-2026). Kept as data in versioned rule sets
// (conductor_rule_sets): every change is a new version with its date and "approved by MD"; old versions stay.
// Kharagpur conductor rules are separate and unchanged (lib/cards).
//
// A conductor job's machine: every rule whose item type, strands and size match gives an allowed machine. A
// priority-2 rule ("only when machine free after priority 1") is offered only when MST-1 has no priority-1 job
// waiting. One machine allowed = that machine; more = the MD's tie-break, else "MACHINE TO CONFIRM". Strands or size
// missing in ERP = "STRANDS NOT IN BOM" / "SIZE NOT IN BOM" (never guessed); nothing matches = "NO RULE - MD TO GIVE".
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client.ts";
import { doneOf, stageOf, type Clone } from "../cards/clone.ts";
import { PP_SERIES } from "./club-sync.ts";
import v1 from "../../prisma/data/polypark_conductor_rules_v1.json" with { type: "json" };

const limit = z.number().nonnegative().nullable();
export const ConductorRule = z.object({
  machine: z.string().min(1),
  priority: z.number().int().min(1),
  item_type: z.array(z.string().min(1)).min(1),
  strands_min: limit, strands_max: limit, sqmm_min: limit, sqmm_max: limit,
  condition: z.enum(["always", "only_when_machine_free_after_priority_1"]),
});
export const TieBreak = z.object({ sqmm: z.number().positive(), order: z.array(z.string().min(1)).min(2), text: z.string() });
export const ConductorRuleSetBody = z.object({
  rules: z.array(ConductorRule).min(1),
  tieBreaks: z.array(TieBreak),
  openPoints: z.array(z.string()).default([]),
});
export type ConductorRule = z.infer<typeof ConductorRule>;
export type ConductorRuleSet = z.infer<typeof ConductorRuleSetBody> & { version: number; approvedOn: string; approvedBy: string; note: string };

export const CODES = {
  confirm: "MACHINE TO CONFIRM",
  noStrands: "STRANDS NOT IN BOM",
  noSize: "SIZE NOT IN BOM",
  noRule: "NO RULE - MD TO GIVE",
} as const;

/** One open conductor job, with what ERP says about it (null = not given). */
export type ConductorJob = { prodOrder: string; item: string; fgType: string | null; itemType: string; strands: number | null; sqmm: number | null; balance: number; unit: string };
export type JobRoute = ConductorJob & { allowed: string[]; machine: string | null; code: string | null; why: string };

/**
 * Item type, strands and size of a conductor line as written in ERP: item type from the FG level (HT power cable,
 * covered conductor) or the conductor name (ACSR / AAAC / AAC); strands only from an ERP level such as "61 STRAND";
 * size from "… SQ. MM." in the item name. Nothing is worked out from anything else.
 */
export function readJob(l: { prodOrder: string; sfgItem: string; fgType: string | null; sfgLevel4: string | null; balance: number; unit?: string }): ConductorJob {
  const fg = (l.fgType ?? "").toUpperCase();
  const item = l.sfgItem.trim();
  const itemType =
    /HT POWER CABLE/.test(fg) ? "HT_POWER_CABLE"
    : /COVERED CONDUCTOR/.test(fg) ? "COVERED_CONDUCTOR"
    : /^ACSR\b/i.test(item) ? "ACSR"
    : /^AAAC\b/i.test(item) ? "AAAC"
    : /^AAC\b/i.test(item) ? "AAC"
    : /ABC/.test(fg) ? "AB_CABLE"
    : /CONTROL/.test(fg) ? "CONTROL_CABLE"
    : /POWER CABLE/.test(fg) ? "LT_POWER_CABLE"
    : "OTHER";
  const strands = /^(\d+)\s*STRANDS?$/i.exec((l.sfgLevel4 ?? "").trim());
  const size = /(\d+(?:\.\d+)?)\s*SQ\.?\s*MM/i.exec(item);
  return { prodOrder: l.prodOrder, item, fgType: l.fgType, itemType, strands: strands ? Number(strands[1]) : null, sqmm: size ? Number(size[1]) : null, balance: l.balance, unit: l.unit ?? "km" };
}

type Hit = "yes" | "no" | "strands" | "size";
/** Does the rule match? "strands" / "size": it depends on a value ERP does not give. */
export function ruleHit(r: ConductorRule, j: Pick<ConductorJob, "itemType" | "strands" | "sqmm">): Hit {
  if (!r.item_type.includes("ANY") && !r.item_type.includes(j.itemType)) return "no";
  const inside = (v: number | null, lo: number | null, hi: number | null, missing: Hit): Hit => {
    if (lo === null && hi === null) return "yes";
    if (v === null) return missing;
    return (lo === null || v >= lo) && (hi === null || v <= hi) ? "yes" : "no";
  };
  const s = inside(j.sqmm, r.sqmm_min, r.sqmm_max, "size");
  if (s === "no") return "no";
  const t = inside(j.strands, r.strands_min, r.strands_max, "strands");
  if (t === "no") return "no";
  return s !== "yes" ? s : t;
}

/** Machines and codes of every job. MST-1 counts as busy when any job has a sure priority-1 match on it. */
export function routeJobs(jobs: ConductorJob[], set: Pick<ConductorRuleSet, "rules" | "tieBreaks">): JobRoute[] {
  const p1 = set.rules.filter((r) => r.priority === 1);
  const mst1Busy = jobs.some((j) => j.balance > 0 && p1.some((r) => r.machine === "MST-1" && ruleHit(r, j) === "yes"));
  return jobs.map((j) => {
    const offered = set.rules.filter((r) => r.condition === "always" || !mst1Busy);
    const hits = offered.map((r) => [r, ruleHit(r, j)] as const);
    const allowed = [...new Set(hits.filter(([, h]) => h === "yes").map(([r]) => r.machine))];
    const out = (machine: string | null, code: string | null, why: string): JobRoute => ({ ...j, allowed, machine, code, why });
    if (j.sqmm === null && hits.some(([, h]) => h === "size")) return out(null, CODES.noSize, "Size not given in ERP for this item");
    if (j.strands === null && hits.some(([, h]) => h === "strands")) return out(null, CODES.noStrands, "Strands not given in ERP for this item");
    if (!allowed.length) return out(null, CODES.noRule, "No rule matches");
    if (allowed.length === 1) return out(allowed[0], null, "One machine allowed");
    const tb = set.tieBreaks.find((t) => t.sqmm === j.sqmm && allowed.every((m) => t.order.includes(m)));
    if (tb) return out(tb.order.find((m) => allowed.includes(m))!, null, `Tie-break: ${tb.text}`);
    return out(null, CODES.confirm, `Allowed: ${allowed.join(", ")}`);
  });
}

const SEED: ConductorRuleSet = { ...ConductorRuleSetBody.parse(v1), version: v1.version, approvedOn: v1.approvedOn, approvedBy: v1.approvedBy, note: v1.note };

type Db = Pick<PrismaClient, "conductorRuleSet">;
const toSet = (r: { version: number; rules: unknown; tieBreaks: unknown; openPoints: unknown; approvedOn: Date; approvedBy: string; note: string }): ConductorRuleSet => ({
  ...ConductorRuleSetBody.parse({ rules: r.rules, tieBreaks: r.tieBreaks, openPoints: r.openPoints }),
  version: r.version, approvedOn: r.approvedOn.toISOString().slice(0, 10), approvedBy: r.approvedBy, note: r.note,
});

/** The rule set in force (newest version); version 1 (MD, 09-Dec-26) is loaded once. */
export async function latestConductorRules(db: Db): Promise<ConductorRuleSet> {
  let row = await db.conductorRuleSet.findFirst({ orderBy: { version: "desc" } });
  if (!row) {
    await db.conductorRuleSet.createMany({
      data: [{ version: 1, rules: SEED.rules, tieBreaks: SEED.tieBreaks, openPoints: SEED.openPoints, approvedOn: new Date(`${SEED.approvedOn}T00:00:00Z`), approvedBy: "MD", note: SEED.note, savedBy: "polypark_conductor_rules_v1.json" }],
      skipDuplicates: true,
    });
    row = await db.conductorRuleSet.findFirst({ orderBy: { version: "desc" } });
  }
  return toSet(row!);
}

export async function conductorRuleVersions(db: Db): Promise<ConductorRuleSet[]> {
  return (await db.conductorRuleSet.findMany({ orderBy: { version: "desc" } })).map(toSet);
}

/** A change to the rules: always a new version, with the MD's approval date; the old versions are kept. */
export async function saveConductorRules(db: Db, body: z.input<typeof ConductorRuleSetBody>, approval: { approvedOn: string; approvedBy: string; note: string }, savedBy: string) {
  if (approval.approvedBy !== "MD") throw new Error('A rule change needs "approved by MD"');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(approval.approvedOn)) throw new Error("Approval date must be yyyy-mm-dd");
  const b = ConductorRuleSetBody.parse(body);
  const last = await latestConductorRules(db);
  return db.conductorRuleSet.create({
    data: { version: last.version + 1, rules: b.rules, tieBreaks: b.tieBreaks, openPoints: b.openPoints, approvedOn: new Date(`${approval.approvedOn}T00:00:00Z`), approvedBy: "MD", note: approval.note, savedBy },
  });
}

/** Settings key of the open Poly Park conductor jobs, stored by the Poly Park sync (scripts/polypark-club-sync.ts). */
export const PP_CONDUCTOR_JOBS = "pp_conductor_jobs";
type Row = Record<string, unknown>;
const txt = (v: unknown) => String(v ?? "").trim();

/** Open conductor lines of Poly Park production orders in the SFG feed (balance = net − done, 0.05 cut-off). */
export function polyParkConductorJobs(c: Pick<Clone, "feed" | "inputs" | "ed" | "splits">): ConductorJob[] {
  const inputs = new Map(c.inputs.map((x) => [txt(x.line_id), x]));
  const seen = new Map<string, ConductorJob>();
  for (const r of c.feed as Row[]) {
    if (!txt(r.PORD_NO).startsWith(PP_SERIES) || stageOf(txt(r.SFG_LEVEL_3_NAME), txt(r.SFG_LEVEL_4_NAME)) !== "CONDUCTOR") continue;
    const net = Number(r.SFG_NET_ORD_QTY) || 0;
    const bal = net - doneOf(r, c, inputs);
    if (bal <= 0.05) continue;
    const key = `${txt(r.PORD_NO)}|${txt(r.SFG_CODE)}`;
    if (seen.has(key)) continue;
    seen.set(key, readJob({ prodOrder: txt(r.PORD_NO), sfgItem: txt(r.SFG_NAME), fgType: txt(r.FG_LEVEL_4_NAME) || null, sfgLevel4: txt(r.SFG_LEVEL_4_NAME) || null, balance: Math.round(bal * 1000) / 1000, unit: txt(r.SFG_UM).toLowerCase() || "km" }));
  }
  return [...seen.values()].sort((a, b) => (a.prodOrder < b.prodOrder ? -1 : a.prodOrder > b.prodOrder ? 1 : 0));
}

export async function storeConductorJobs(db: Pick<PrismaClient, "setting">, jobs: ConductorJob[], pulledAt: string) {
  const value = JSON.parse(JSON.stringify({ pulledAt, jobs }));
  await db.setting.upsert({
    where: { key: PP_CONDUCTOR_JOBS },
    create: { key: PP_CONDUCTOR_JOBS, value, description: "Open Poly Park conductor jobs from the SFG feed (item type, strands, size as ERP gives them)", updatedBy: "sync" },
    update: { value, updatedBy: "sync" },
  });
}

export async function loadConductorJobs(db: Pick<PrismaClient, "setting">): Promise<{ pulledAt: string; jobs: ConductorJob[] } | null> {
  const s = await db.setting.findUnique({ where: { key: PP_CONDUCTOR_JOBS } });
  return s ? (s.value as unknown as { pulledAt: string; jobs: ConductorJob[] }) : null;
}
