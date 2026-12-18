// Curing dashboard (Laser-Power-Infra/curing-dashboard): Sioplas core drums, their curing and the hot set test entered
// there. Pure shaping here; the read is in source.ts. Pass / Fail is the one typed in the Curing dashboard, never recomputed.

export type CuringRow = {
  drumNo: string;
  line: string | null;
  prodOrders: string[];
  unloadDate: Date | null;
  cycleNo: number | null;
  curingStartAt: Date | null;
  curingEndAt: Date | null;
  plannedHrs: number | null;
  actualHrs: number | null;
  timeCheck: string | null; // OK | UNDER_CURED | NO_RECIPE
  status: string | null; // DrumStatus of the curing dashboard
  result: string | null; // PASS | FAIL
  hotSetPct: number | null;
  permanentSetPct: number | null;
  testedAt: Date | null;
};

export const CURING_STATUS: Record<string, string> = {
  MADE: "Made, not in curing",
  MISSING: "Missing",
  IN_CURING: "In curing",
  AWAITING_TEST: "Waiting for hot set",
  TEST_OVERDUE: "Hot set overdue",
  FAILED: "Hot set failed",
  PASSED: "Hot set passed",
  REQUISITION_RAISED: "Passed, requisition raised",
  SENT: "Passed, sent to Poly Park",
  DATA_ERROR: "Data error",
  NOT_CURING_ITEM: "Not a curing item",
};

export const statusText = (r: Pick<CuringRow, "status" | "result" | "curingEndAt" | "curingStartAt">) =>
  r.result === "PASS" ? "Hot set passed" : r.result === "FAIL" ? "Hot set failed" : r.status ? (CURING_STATUS[r.status] ?? r.status) : r.curingEndAt ? "Waiting for hot set" : r.curingStartAt ? "In curing" : "Not in curing";

export const statusTone = (text: string): "good" | "critical" | "warning" | "neutral" =>
  /passed/i.test(text) ? "good" : /failed|overdue|missing|error/i.test(text) ? "critical" : /waiting|in curing|not in curing|made/i.test(text) ? "warning" : "neutral";

/** Counts for a set of drums: tested, passed, failed, waiting. Latest curing cycle of each drum only. */
export function hotSetSummary(rows: CuringRow[]) {
  const latest = new Map<string, CuringRow>();
  for (const r of rows) {
    const k = `${r.line ?? ""}|${r.drumNo}|${r.unloadDate?.toISOString() ?? ""}`;
    const was = latest.get(k);
    if (!was || (r.cycleNo ?? 0) > (was.cycleNo ?? 0)) latest.set(k, r);
  }
  const drums = [...latest.values()];
  const passed = drums.filter((d) => d.result === "PASS").length;
  const failed = drums.filter((d) => d.result === "FAIL").length;
  const underCured = drums.filter((d) => d.timeCheck === "UNDER_CURED").length;
  return { drums: drums.length, passed, failed, waiting: drums.length - passed - failed, underCured };
}
