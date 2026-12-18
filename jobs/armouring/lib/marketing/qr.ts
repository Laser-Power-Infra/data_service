// QR check (docs/marketing/03-Developer-Guide.md §5.2, §5.3; MD mail 14-Dec-26): a tender's QR lines against what
// Laser has. Pure: the evidence is read by lib/marketing/write.ts runQrCheck. Categories the guide gives no formula
// for (manufacturing capacity, ISO/BIS certificate, other) are set by hand and never touched here.
import { COVID_LETTER, standing, validity } from "../tender/standard/type-test-validity.ts";

export const QR_TYPES = ["Technical", "Financial"] as const;
export const QR_CATEGORIES = ["Supply experience", "Single order value", "Type test", "Turnover", "Net worth", "Manufacturing capacity", "Certificate (ISO/BIS)", "Other"] as const;
export const MATCH_STATUSES = ["Met", "Partly", "Not met", "Unchecked"] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];
export const AUTO_CATEGORIES: readonly string[] = ["Supply experience", "Single order value", "Type test", "Turnover", "Net worth"];

export type QrLine = { category: string; min_value: number | null; period_years: number | null; certificate_required: boolean; mandatory: boolean; match_status: MatchStatus; gap_note?: string | null; requirement_text?: string };
/** One past supply line (an ERP sale bill line) that the QR line's item text matches. `order` = customer + PO. */
export type Supply = { order: string; date: string | null; qty: number; value: number; verified: boolean };
export type FinYear = { fy: string; turnover: number | null; net_worth: number | null; audited: boolean };
export type TypeTest = { certNo: string | null; expire: string | null; issued?: string | null; /** The tests the report covers, where it has been read. */ tests?: string[] };
export type Evidence = { supplies: Supply[]; years: FinYear[]; typeTests: TypeTest[]; /** Type tests the requirement names. */ testsAsked?: string[] };
export type Match = { status: MatchStatus; evidence: string[]; gap: string | null };

const unchecked = (gap: string): Match => ({ status: "Unchecked", evidence: [], gap });
const yearsBack = (today: string, n: number) => `${Number(today.slice(0, 4)) - n}${today.slice(4)}`;
const orders = (s: Supply[]) => [...new Set(s.map((x) => x.order))];

/** §5.2 for one line; null = no formula for its category (the status set by hand stays). */
export function matchLine(line: QrLine, ev: Evidence, today: string, submission: string | null): Match | null {
  const min = line.min_value;
  switch (line.category) {
    case "Supply experience": {
      if (min === null) return unchecked("Minimum quantity not entered");
      const within = ev.supplies.filter((s) => line.period_years === null || (s.date !== null && s.date >= yearsBack(today, line.period_years)));
      const sum = (list: Supply[]) => list.reduce((a, s) => a + s.qty, 0);
      if (sum(within) < min) return { status: "Not met", evidence: orders(within), gap: `Supplied ${sum(within)} against ${min} needed` };
      const verified = within.filter((s) => s.verified);
      if (!line.certificate_required || sum(verified) >= min) return { status: "Met", evidence: orders(line.certificate_required ? verified : within), gap: null };
      // Met on quantity, but only with supplies that have no verified performance certificate (R7).
      return { status: "Partly", evidence: orders(within), gap: `Verified performance certificate missing for: ${orders(within.filter((s) => !s.verified)).join("; ")}` };
    }
    case "Single order value": {
      if (min === null) return unchecked("Minimum order value not entered");
      const byOrder = new Map<string, number>();
      for (const s of ev.supplies) byOrder.set(s.order, (byOrder.get(s.order) ?? 0) + s.value);
      const hit = [...byOrder].find(([, v]) => v >= min);
      return hit ? { status: "Met", evidence: [hit[0]], gap: null } : { status: "Not met", evidence: [], gap: "No single order of the needed value" };
    }
    case "Turnover": {
      if (min === null || line.period_years === null) return unchecked("Minimum turnover and number of years are both needed");
      const audited = ev.years.filter((y) => y.audited && y.turnover !== null).sort((a, b) => b.fy.localeCompare(a.fy)).slice(0, line.period_years);
      if (audited.length < line.period_years) return unchecked(`Only ${audited.length} audited year(s) in the Credentials Master, ${line.period_years} needed`);
      const avg = audited.reduce((a, y) => a + y.turnover!, 0) / audited.length;
      return avg >= min ? { status: "Met", evidence: audited.map((y) => `FY ${y.fy}`), gap: null } : { status: "Not met", evidence: audited.map((y) => `FY ${y.fy}`), gap: `Average turnover of the last ${audited.length} audited years is below the minimum` };
    }
    case "Net worth": {
      const latest = ev.years.filter((y) => y.audited && y.net_worth !== null).sort((a, b) => b.fy.localeCompare(a.fy))[0];
      if (!latest) return unchecked("No audited year with net worth in the Credentials Master");
      // "or positive, as worded": no minimum entered = net worth must be above zero.
      return (min === null ? latest.net_worth! > 0 : latest.net_worth! >= min) ? { status: "Met", evidence: [`FY ${latest.fy}`], gap: null } : { status: "Not met", evidence: [`FY ${latest.fy}`], gap: "Latest audited net worth is below the requirement" };
    }
    case "Type test": {
      const need = submission ?? today;
      const words = (t: TypeTest) => `Type test ${t.certNo ?? "(no number)"}${t.tests?.length ? `: ${t.tests.join(", ")}` : ""}`;
      const on = (t: TypeTest) => standing(validity(t.issued ?? null, t.expire), need);
      const valid = ev.typeTests.filter((t) => on(t) === "Valid");
      if (valid.length) {
        // the tests the requirement names, against the tests read in the valid reports (user, 16-Dec-26); reports never read cannot say
        const read = valid.filter((t) => t.tests?.length), covered = new Set(read.flatMap((t) => t.tests!));
        const missing = (ev.testsAsked ?? []).filter((n) => !covered.has(n));
        return missing.length
          ? { status: "Partly", evidence: valid.map(words), gap: `Test not found in the valid reports read: ${missing.join(", ")}` }
          : { status: "Met", evidence: valid.map(words), gap: null };
      }
      const covid = ev.typeTests.filter((t) => on(t) === "Valid only with Covid letter");
      if (covid.length) return { status: "Partly", evidence: covid.map(words), gap: `Valid only with the ${COVID_LETTER.name} enclosed (valid up to 30-09-2022 by it)` };
      return { status: "Not met", evidence: [], gap: ev.typeTests.length ? `Type test report(s) found but none valid on ${need}: ${ev.typeTests.map((t) => t.certNo ?? "(no number)").join(", ")}` : "No type test report found" };
    }
    default:
      return null;
  }
}

export type Fit = "Fit" | "Gap" | "Not fit" | "Not checked";
/** §5.3: all lines Met → Fit; a Not met mandatory line → Not fit; otherwise Gap. No line checked yet → Not checked. */
export function tenderFit(lines: Pick<QrLine, "match_status" | "mandatory">[]): Fit {
  if (!lines.length || lines.every((l) => l.match_status === "Unchecked")) return "Not checked";
  if (lines.every((l) => l.match_status === "Met")) return "Fit";
  return lines.some((l) => l.mandatory && l.match_status === "Not met") ? "Not fit" : "Gap";
}

/** §5.3: the missing-document list = every Partly line with what is missing. */
export const missingDocuments = (lines: Pick<QrLine, "match_status" | "gap_note" | "requirement_text">[]) =>
  lines.filter((l) => l.match_status === "Partly").map((l) => `${l.requirement_text ?? ""}: ${l.gap_note ?? "document missing"}`);
