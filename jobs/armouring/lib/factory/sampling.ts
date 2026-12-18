// Phase 3: cut-section sampling by IS. Pure rules: which standard, how many drums, which drums, pass or fail, lot verdict.
import { randomInt } from "node:crypto";

export const SAMPLE_STAGES = [
  { key: "conductor", label: "Conductor" },
  { key: "insulation", label: "Insulation" },
  { key: "inner", label: "Inner sheath" },
  { key: "armouring", label: "Armouring" },
  { key: "outer", label: "Outer sheath" },
  { key: "testing", label: "Finished drum" },
] as const;
export type SampleStage = (typeof SAMPLE_STAGES)[number]["key"];
export const isSampleStage = (s: string): s is SampleStage => SAMPLE_STAGES.some((x) => x.key === s);
export const stageLabel = (s: string) => SAMPLE_STAGES.find((x) => x.key === s)?.label ?? s;

/** XLPE cables → IS 7098 (Part 1); PVC → IS 1554 (Part 1); anything else is not decided here. */
export function standardFor(insulation: string | null | undefined): { standard: string; insulation: "XLPE" | "PVC" } | null {
  if (/XLPE/i.test(insulation ?? "")) return { standard: "IS 7098-1", insulation: "XLPE" };
  if (/PVC/i.test(insulation ?? "")) return { standard: "IS 1554-1", insulation: "PVC" };
  return null;
}

export type ScaleRow = { edition: string; lotFrom: number; lotTo: number | null; sample: number; accept: number };

/** The latest edition loaded for the standard (editions compare as years). */
export const latestEdition = (rows: { edition: string }[]) => [...new Set(rows.map((r) => r.edition))].sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0] ?? null;

/** n and defectives allowed for a lot of N drums; never more drums than the lot has. */
export function scaleFor(rows: ScaleRow[], drums: number): { sample: number; accept: number } | null {
  const r = rows.find((x) => drums >= x.lotFrom && (x.lotTo === null || drums <= x.lotTo));
  return r ? { sample: Math.min(r.sample, drums), accept: r.accept } : null;
}

/** n different drum numbers out of 1..N, at random (crypto), sorted. */
export function pickDrums(drums: number, sample: number, rand: (max: number) => number = (m) => randomInt(m)): number[] {
  const all = Array.from({ length: drums }, (_, i) => i + 1);
  for (let i = all.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [all[i], all[j]] = [all[j], all[i]];
  }
  return all.slice(0, sample).sort((a, b) => a - b);
}

export type Check = { id: number; name: string; unit: string | null; kind: string; limit: number | null; onlyFor: string | null };

/** Pass or fail of one reading; null when the check has no limit yet (set it on the lot first). */
export function judge(kind: string, limit: number | null, value: number | null, ok: boolean | null): boolean | null {
  if (kind === "ok") return ok;
  if (limit === null || value === null || Number.isNaN(value)) return null;
  return kind === "min" ? value >= limit : value <= limit;
}

/** The limit a check uses on a lot: its fixed IS value, else the one set on the lot. */
export const limitOf = (c: Check, lotLimits: Record<string, number>) => c.limit ?? (Number.isFinite(lotLimits[String(c.id)]) ? lotLimits[String(c.id)] : null);

export type Reading = { drumNo: number; checkId: number; pass: boolean };
export type LotVerdict = { sampled: number; defective: number; status: "Sampling" | "Accepted" | "Rejected"; drums: { drumNo: number; done: number; failed: number }[] };

/**
 * A drum is sampled when every check has a reading; it is defective when any reading failed. The lot is Rejected as soon
 * as defectives pass the number allowed, Accepted when all n drums are sampled within it, else still Sampling.
 */
export function lotVerdict(lot: { picked: number[]; accept: number }, checkIds: number[], readings: Reading[]): LotVerdict {
  const drums = lot.picked.map((drumNo) => {
    const mine = readings.filter((r) => r.drumNo === drumNo && checkIds.includes(r.checkId));
    return { drumNo, done: mine.length, failed: mine.filter((r) => !r.pass).length };
  });
  const defective = drums.filter((d) => d.failed > 0).length;
  const sampled = drums.filter((d) => checkIds.length > 0 && d.done >= checkIds.length).length;
  const status = defective > lot.accept ? "Rejected" : sampled === lot.picked.length && checkIds.length > 0 ? "Accepted" : "Sampling";
  return { sampled, defective, status, drums };
}
