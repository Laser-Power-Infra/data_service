// The KHG Google Sheets of the Cable mfg unit new apps (docs/khg-apps-rules.md section 3): the allow-list, the shape of a
// live read and its pure helpers. Safe in browser code; the reader itself (googleapis, server only) is lib/khg/live-read.ts.

/** The only sheets the apps may open (docs/khg-apps-rules.md section 3). */
export const KHG_SHEETS = {
  CAPGOODS: "1P3jGiGkRa4I_MLQy1l4OEd8cq5tOSa3tdZywUzscdD0",
  CALLLIST: "174Ba3ki1kPju6G8zBIA8-RZ122hPlJAaRmjjsZFPN2I",
  MASTER: "1Z4slaGeYNXHO0glHS5lZZvkIzJuZLKemWgB5myIfvPo",
  CCVBLDG: "1fH7tO6RNUlNsraVkMd5z3sPUEh-LzeY8e6n9QQYLDN8",
  EXTRUDER: "1RJXMlI7NsO7Out5jFXDyEMMPJdDrGHeXm0ETG6DIkPI",
  LANDFILL: "1U_iSHSeLGB8F7cBdZ1k80p_9jenkPCBv91ea55My64o",
  WALL: "1NgEAbIgtXvXDNQ4e_A6eegPMLV5Ryb3gT8ZscOz8FoQ",
  CAGES: "1gdGL6EyRxwMEH_vsffEFro1eByzE4yZP82EWYyXzI34",
  LINTUCIV: "1TWv282SHUIrbRtLKLhG3CMEzEt14qGH4bKHFCWTU2lI",
  LINTUBOQ: "1chnAnSd2vqUUJlolHmkQkEu3INlDRmTPrXd6pNu1T2Q",
} as const;
export type KhgSheet = keyof typeof KHG_SHEETS;

/** One tab as shown in the sheet (FORMATTED_VALUE), every cell a string. */
export type LiveTab = { tab: string; rows: string[][] };
/** What a live read gave: the tabs asked for (a tab the sheet does not have is left out), or why it could not be read. */
export type LiveRead = { ok: true; at: Date; tabs: LiveTab[] } | { ok: false; reason: "not-configured" | "not-shared" | "error"; message: string };

/** A tab of a live read, or undefined when it is not there. */
export const tabOf = (r: LiveRead, tab: string): LiveTab | undefined => (r.ok ? r.tabs.find((t) => t.tab === tab) : undefined);

/**
 * A tab's rows as records keyed by header text (trimmed; line breaks as a space, as in docs/khg-sheet-map.md), blank rows
 * left out. `headerRow` is the 0-based row of the headers. Columns are found by header, never by letter.
 */
export function records(t: LiveTab | undefined, headerRow = 0): Record<string, string>[] {
  if (!t) return [];
  const head = (t.rows[headerRow] ?? []).map((h) => h.replace(/\s+/g, " ").trim());
  return t.rows
    .slice(headerRow + 1)
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]).filter(([h]) => h)));
}
