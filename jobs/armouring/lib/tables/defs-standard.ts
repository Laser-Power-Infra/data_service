// Standard CSD and type test report masters (user, 16-Dec-26): shown on the Masters desk and under 1 Enquiry. Read from lib/tender/standard.
import { COVID_LETTER, standing, validity } from "../tender/standard/type-test-validity.ts";
import type { ColumnDef, RowsTableDef } from "./defs.ts";

const text = (key: string, label: string, o: Partial<ColumnDef> = {}): ColumnDef => ({ key, label, kind: "text", ...o });

export const STANDING_TONES = { Valid: "good", "Valid only with Covid letter": "warning", Expired: "critical", "No date": "neutral" } as const;
const dmy = (d: string) => d.split("-").reverse().join("-");
/** A report's validity as the tables show it; the letter's link for every report the letter extends. */
export function standingCells(v: { till: string | null; covidTill: string | null }, today: string) {
  const till = v.till ? `till ${dmy(v.till)}` : null;
  return { standing: standing(v, today), covidNote: v.covidTill ? `${till}; with the Covid letter till ${dmy(v.covidTill)}` : till, letter: v.covidTill ? COVID_LETTER.url : null };
}

export const STANDARD_TABLES = {
  "standard-csd": {
    name: "standard-csd",
    title: "Standard CSD",
    roles: [],
    defaultSize: 25,
    defaultSort: { key: "code", dir: "asc" },
    columns: [
      text("code", "Item code", { copy: true }), text("name", "Item name", { wrap: true }), text("type", "Item type"), text("file", "CSD", { link: true }),
      text("result", "Check", { tones: { Matches: "good", "Does not match": "critical", "Code not in item master": "warning", "File does not open": "critical" } }),
      text("mismatch", "What does not match", { wrap: true }), text("shown", "Drawing shown", { tones: { "Title block corrected": "good", "Drawn by the app": "accent", "To be drawn": "critical", "As uploaded": "neutral" } }), text("titleBlock", "Title block still to fill", { wrap: true }), text("uploaded", "Uploaded"),
    ],
    rows: async () => {
      const { STANDARD_CSDS } = await import("../tender/standard/index.ts");
      return STANDARD_CSDS.map((c) => ({ code: c.code, name: c.name, type: c.type || null, file: c.url, shown: { corrected: "Title block corrected", original: "As uploaded", drawn: "Drawn by the app", none: "To be drawn" }[c.shown], result: c.result, mismatch: c.mismatch || null, titleBlock: c.titleBlock || null, uploaded: c.uploaded || null }));
    },
  },
  "type-test-reports": {
    name: "type-test-reports",
    title: "Type test reports",
    roles: [],
    defaultSize: 25,
    defaultSort: { key: "issued", dir: "desc" },
    columns: [
      text("certNo", "Report no.", { copy: true, note: "lab", width: 190 }), text("lab", "Laboratory", { hidden: true }), text("code", "Item code", { copy: true, width: 130 }), text("name", "Item name", { wrap: true, width: 220 }),
      text("type", "Item type", { width: 140 }), text("file", "Report", { link: true, width: 90 }), text("tests", "Tests included (page)", { wrap: true, width: 640 }), text("standards", "Standard", { width: 110 }),
      // the note is the last valid day; the header's filter takes the issue date
      text("standing", "Validity today", { tones: STANDING_TONES, note: "covidNote", rangeOf: "issued", width: 150 }), text("covidNote", "Valid till", { hidden: true }), { key: "issued", label: "Issued", kind: "day", hidden: true },
      text("remarks", "To check", { wrap: true, width: 200 }),
    ],
    rows: async () => {
      const [{ TYPE_TEST_REPORTS }, { todayIst }] = await Promise.all([import("../tender/standard/index.ts"), import("../tender/logistics-data.ts")]);
      const today = todayIst();
      return TYPE_TEST_REPORTS.map((t) => {
        const { standing: word, covidNote } = standingCells(validity(t.issued, t.expire), today), opens = t.result !== "File does not open";
        return {
          certNo: t.certNo, lab: t.lab, code: t.code, name: t.name, type: t.type || null, file: opens ? t.url : null, tests: t.tests.map((x) => `${x.name} (${x.page})`).join(", ") || null,
          standards: t.standards.join(", ") || null, standing: word, covidNote, issued: t.issued, remarks: [...(opens ? [] : ["File does not open: upload it again"]), ...t.remarks].join("; ") || null,
        };
      });
    },
  },
} satisfies Record<string, RowsTableDef>;
