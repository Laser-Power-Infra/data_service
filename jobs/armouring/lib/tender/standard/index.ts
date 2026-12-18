// Laser's standard CSDs by ERP item code and its type test reports, from Samrat's sheet "CSD UPLOADING/TYPE TEST ATTACHMENT" (16-Dec-26).
// Every PDF was opened and read once (docs/standard-csd-and-type-tests.md); a new upload is not here until that is done again. Server side only.
import csdJson from "./csd.json" with { type: "json" };
import testsJson from "./type-tests.json" with { type: "json" };
import namesJson from "./test-names.json" with { type: "json" };

import { standing, validity } from "./type-test-validity.ts";

export const CSD_RESULTS = ["Matches", "Does not match", "Code not in item master", "File does not open"] as const;
export type StandardCsd = { code: string; name: string; type: string; result: (typeof CSD_RESULTS)[number]; mismatch: string; titleBlock: string; uploaded: string; /** Samrat's file. */ source: string;
  /** What the app shows (user, 16-Dec-26): the file with the company name corrected, the file as it is, the app's own drawing where the file is wrong or lost, or nothing. */ shown: "corrected" | "original" | "drawn" | "none"; url: string | null };
export const STANDARD_CSDS: StandardCsd[] = (csdJson as string[][]).map(([code, name, type, result, mismatch, titleBlock, uploaded, source, shown]) => ({ code, name, type, result: result as StandardCsd["result"], mismatch, titleBlock, uploaded, source, shown: shown as StandardCsd["shown"],
  url: shown === "none" ? null : `/api/enquiry/standard-csd?code=${code}` }));
const byCode = new Map(STANDARD_CSDS.map((c) => [c.code, c]));
export const anyStandardCsd = (code: string): StandardCsd | null => byCode.get(code.trim().toUpperCase()) ?? null;
/** The standard CSD of an item code: its checked drawing, or the app's own where the file was of another item or lost. */
export const standardCsd = (code: string | null | undefined): (StandardCsd & { url: string }) | null => {
  const c = byCode.get((code ?? "").trim().toUpperCase());
  return c?.url && c.result !== "Code not in item master" ? { ...c, url: c.url } : null;
};

export type TypeTestReport = { id: number; lab: string; certNo: string | null; issued: string | null; expire: string | null; code: string; name: string; type: string;
  /** The tests read in the report, each with the first page that names it. */ tests: { name: string; page: number }[]; standards: string[]; result: string; remarks: string[]; pages: number; url: string };
type RawTest = [number, string, string | null, string, string, string, string, string, [string, number][], string[], string, string[], number, string];
export const TYPE_TEST_REPORTS: TypeTestReport[] = (testsJson as unknown as RawTest[]).map(([id, lab, certNo, issued, expire, code, name, type, tests, standards, result, remarks, pages, url]) =>
  ({ id, lab, certNo, issued: issued || null, expire: expire || null, code, name, type, tests: tests.map(([n, page]) => ({ name: n, page })), standards, result, remarks, pages, url }));

/** CPRI and ERDA are taken before any other NABL laboratory (user, 17-Dec-26). */
export const firstChoiceLab = (lab: string) => /central power research|\bcpri\b|electrical research (and|&) development|\berda\b/i.test(lab);
/** The report was read and is of this item, from Laser: the size, voltage and company name were found in it. */
const ofItsItem = (t: TypeTestReport) => t.result === "Checked" && t.tests.length > 0 && !t.remarks.some((r) => /^(Size|Wire|Voltage|Laser name)/.test(r));
/** The one type test shown for an item (user, 17-Dec-26): valid that day; CPRI / ERDA first, then the most tests covered, then the newest. */
export function bestTypeTest(code: string | null | undefined, today: string): (TypeTestReport & { till: string }) | null {
  const want = (code ?? "").trim().toUpperCase();
  if (!want) return null;
  return TYPE_TEST_REPORTS.filter((t) => t.code.toUpperCase() === want && ofItsItem(t))
    .map((t) => ({ ...t, ...validity(t.issued, t.expire) })).filter((t): t is typeof t & { till: string } => standing(t, today) === "Valid")
    .sort((a, b) => Number(firstChoiceLab(b.lab)) - Number(firstChoiceLab(a.lab)) || b.tests.length - a.tests.length || (b.issued ?? "").localeCompare(a.issued ?? ""))[0] ?? null;
}
/** ERP codes with a standard CSD that is of its item, and with a valid type test, for the enquiry list's SQL. */
export const standardCsdCodes = () => STANDARD_CSDS.filter((c) => standardCsd(c.code)).map((c) => c.code);
export const typeTestedCodes = (today: string) => [...new Set(TYPE_TEST_REPORTS.map((t) => t.code.toUpperCase()))].filter((c) => bestTypeTest(c, today));
/** Today in India, yyyy-mm-dd. */
export const istToday = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

const TEST_NAMES = (namesJson as [string, string][]).map(([name, re]) => ({ name, re: new RegExp(re, "i") }));
/** The type tests a tender's requirement names. */
export const testsNamedIn = (text: string) => TEST_NAMES.filter((t) => t.re.test(text)).map((t) => t.name);
