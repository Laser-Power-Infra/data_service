// Card 1 of 8 – Summary, in the Card No. 3 layout (1_KGP_Summary_Card_No3, 08-Dec-26): tiles and actions on page 1,
// then the parts of the card, what is not planned, the values to confirm and the sources.
import { cardTitle } from "../data.ts";
import { dMon, esc, TO_CONFIRM, type Action } from "./html.ts";
import { XCAP } from "../no3/plan.ts";
import { MS11_CHECKS, MS11_CONFIG_TABLE, MS11_RULE_11DEC, MS11_SINGLE_RULE, SPLIT_NOT_CHOSEN, type SplitCode } from "../no3/ms11.ts";
import type { Model } from "./model.ts";
import { actionPanel, actionRef, b, chunk, doc, h2, sub, table, td, tiles, tr, type Col, type PageHead } from "./no3.ts";

/** MD rule 11-Dec-26 (J): " · split not chosen: J1 25 days (…)" – the reason codes of the days MS-11 full ran. */
const splitWhy = (x: Partial<Record<SplitCode, number>> | undefined) => {
  const xs = Object.entries(x ?? {}).filter(([, n]) => n);
  return xs.length ? ` · split not chosen: ${xs.map(([c, n]) => `${c} ${n} days (${SPLIT_NOT_CHOSEN[c as SplitCode]})`).join("; ")}` : "";
};

/** Rows on page 2 (parts + not planned + to confirm) before the to-confirm table goes on to the next page. */
const PAGE2_ROWS = 17;
const CONFIRM_ROWS = 24;
/** A to-confirm row with no machine is about the order alone. */
const noMachine = (s: string) => !s || s === "–";

/** The "For:" bar of the two management cards: the person responsible for the card (R2 owner CARD_RESPONSIBLE). */
export const responsible = (m: Model) => `Responsible: ${m.owner("CARD_RESPONSIBLE")}`;

export function renderSummary(m: Model): string {
  const { counts: c, machines, d } = m;
  // MD 27-Nov: a job not in the ERP BOM is only a disclaimer on the summary, not a BOM change to confirm.
  const confirm = d.toConfirm.filter((t) => t.field !== "BOM");
  const noBom = d.toConfirm.filter((t) => t.field === "BOM");
  const parts = 3 + d.r2.sections.length;
  const slowest = machines.find((mv) => mv.name === m.bottleneck);
  const checks = m.issue.checks ?? null;
  const num = (n: number) => td(String(n), "r");

  const tileRows =
    tiles([
      { lab: "Period from", val: dMon(m.d0) },
      { lab: "Period to", val: dMon(m.periodEnd) },
      { lab: "Days", val: String(m.nDays) },
      { lab: "Data as of", val: m.sfgAsOf ?? TO_CONFIRM, sub: "SFG · Club & Run" },
      { lab: "Card parts", val: String(parts), sub: "files" },
      { lab: "Machines working", val: String(c.working), sub: `of ${machines.length}` },
      { lab: "Job lines", val: String(c.n), sub: "checked" },
    ]) +
    tiles([
      { lab: "Feed in stock", val: String(c.s), sub: "lines" },
      { lab: "Feed from previous machine", val: String(c.n - c.s - c.missing), sub: "lines · ≥ 1 day ahead" },
      { lab: "Feed missing", val: String(c.missing), sub: "lines" },
      { lab: "Slowest step", val: m.bottleneck ?? TO_CONFIRM, sub: slowest ? `${slowest.workingDays} working days` : "" },
      { lab: "ACSR FG drum lines", val: String(c.drumLines), sub: c.drumMachines.join(" · ") || "–" },
      { lab: "Not planned", val: String(d.notPlanned.length), sub: "order groups" },
      { lab: "To confirm", val: String(confirm.length), sub: "items" },
    ]);

  const actions: Action[] = [
    ...confirm.map((t) => ({ item: [t.machine, t.orderRef].filter((x) => !noMachine(x)).join(" · "), action: `${m.actionLabel("CONFIRM")} · ${t.field} · ${t.valueUsed}`, who: t.who, by: m.byTime })),
    // Card No. 3 (render.py): the proposed rules and the card itself go to the MD.
    ...(checks ? [{ item: "Proposed rules", action: `OK / change · ${checks.proposed.length} rules`, who: "MD", by: m.byTime }] : []),
    // A card still under review is approved before it is issued.
    ...(checks
      ? [{ item: `${cardTitle(m.issue)}`, action: "Review · approve for issue", who: "MD", by: m.byTime }]
      : m.issue.review
        ? [{ item: `${cardTitle(m.issue)}`, action: m.actionLabel("REVIEW_ISSUE"), who: m.owner("REVIEW_ISSUE"), by: m.byTime }]
        : []),
  ];

  // Card No. 3 cover checks (render.py "# 1 Summary"); none on an issue built before them.
  const lotCheck = checks
    ? h2("Club & Run lot run order check") +
      (checks.lotBreaks.length ? `<p class="sub">${b("LOT ORDER BREAK – card not issued", "cr")}</p>` : "") +
      table(
        [{ head: "Machine", w: 16 }, { head: "Stage", w: 14 }, { head: "Date", w: 12 }, { head: "Order run", w: 20 }, { head: "After later lot", w: 26 }, { head: "Result", w: 12 }],
        checks.lotBreaks.length
          ? checks.lotBreaks.map((x) => tr([td(esc(x.machine)), td(esc(x.stage)), td(esc(x.day)), td(esc(x.order)), td(esc(x.after)), td(b("ERROR", "cr"))]))
          : [tr([`<td colspan="6">${esc("Breaks: 0 · Laying · Armouring · Inner · Outer · OK")}</td>`])],
      )
    : "";
  const capText = (machine: string) => Object.entries(XCAP[machine] ?? {}).map(([k, v]) => `${k} ${v} t`).join(" · ") || TO_CONFIRM;
  const extruderCheck = checks
    ? h2("Extruder capacity check · planned compound against MD t / day") +
      table(
        [
          { head: "Machine", w: 11 }, { head: "MD capacity / day", w: 15 }, { head: "Working days", w: 9, cls: "r" }, { head: "Planned t / day", w: 10, cls: "r" }, { head: "Days full", w: 8, cls: "r" },
          { head: "Days below · feed", w: 11, cls: "r" }, { head: "Days below · proposed stock limit", w: 15, cls: "r" }, { head: "Days below · other", w: 11, cls: "r" }, { head: "Result", w: 10 },
        ],
        checks.extruders.map((x) =>
          tr([td(esc(x.machine)), td(esc(capText(x.machine))), num(x.days), td(x.tPerDay.toFixed(2), "r"), num(x.full), num(x.feed), num(x.limit), num(x.error), td(x.limit + x.error ? b("ERROR", "cr") : b("OK"))]),
        ),
      )
    : "";
  const proposed = checks
    ? h2("Proposed rules – not MD rules · awaiting MD OK") +
      table(
        [{ head: "#", w: 4 }, { head: "Machine · rule", w: 62 }, { head: "Value used", w: 20 }, { head: "Status", w: 14 }],
        checks.proposed.map((x, i) => tr([td(String(i + 1)), td(esc(x.where)), td(esc(x.value)), td(b("Proposed"))])),
      ) +
      (checks.mdRules
        ? h2("MD rules 11-Dec-26 – in force in this plan") +
          table(
            [{ head: "#", w: 4 }, { head: "Machine · rule", w: 62 }, { head: "Value used", w: 20 }, { head: "Status", w: 14 }],
            checks.mdRules.map((x, i) => tr([td(String(i + 1)), td(esc(x.where)), td(esc(x.value)), td(b("MD rule 11-Dec-26"))])),
          )
        : "")
    : "";
  /** Rows the two checks take on page 2, so the to-confirm table there is cut shorter. */
  const checkRows = checks ? Math.max(1, checks.lotBreaks.length) + checks.extruders.length + 4 : 0;

  // MD rule update 10-Dec-26: MS-11 / MS-19, the MS-11 jobs, MS-19 and DT-9 (cards planned under it only)
  const ms = checks?.ms11;
  const ms11Pages = ms
    ? [
        h2("MS-11 / MS-19 configurations · Praveen Paul mail 10-Dec-26") +
          table(
            [{ head: "Configuration", w: 14 }, { head: "Cages", w: 34 }, { head: "Wires", w: 10 }, { head: "Taping", w: 24 }, { head: "Shape", w: 18 }],
            MS11_CONFIG_TABLE.map((x) => tr([td(b(x.config)), td(esc(x.cages)), td(esc(x.wires)), td(esc(x.taping)), td(esc(x.shape))])),
          ) +
          h2("Checks, in order") +
          table([{ head: "#", w: 4 }, { head: "Check", w: 96 }], MS11_CHECKS.map((x, i) => tr([td(String(i + 1)), td(esc(x))]))) +
          h2("Single / split") +
          table(
            [{ head: "Rule", w: 60 }, { head: "37-wire need", w: 20 }, { head: "Mode used", w: 20 }],
            [ms.days ? tr([td(esc(MS11_RULE_11DEC)), td("–", "r"), td(b(ms.mode + splitWhy(ms.notSplit)))]) : tr([td(esc(MS11_SINGLE_RULE)), td(`${ms.need37} core km / day`, "r"), td(b(ms.mode))])],
          ) +
          h2("Machines") +
          table(
            [{ head: "Machine", w: 14 }, { head: "Rate", w: 56 }, { head: "Status", w: 30 }],
            [
              ...(ms.days
                ? [
                    ["MS-11", "Full 14 · split 12 core km a day (split: 19-wire input from Skip (12+7)-1 / -2) · ≤ 27 core km ahead of Sioplas 4", "MD rule 11-Dec-26"],
                    ["MS-19", "12 core km a day · makes all 37 wires itself · round, no taping", "MD rule 11-Dec-26 · crew later"],
                    ["MS-14", "12.6 core km a day", "MD rule 11-Dec-26"],
                  ]
                : [
                    ["MS-11", "7 core km a shift · 1 shift at 33 kV, 2 at 11 kV · ≤ 27 core km ahead of Sioplas 4", "Full / split capacity to confirm"],
                    ["MS-19", "37-wire, round, no taping", "Capacity to confirm · crew later"],
                  ]),
              ["DT-9", "Shaped 8 · round 12 km/day · min 70 sq mm · above 4 cores min 16 sq mm", "Laying 5 work (except md list) · AB cable with PVC outer core"],
            ].map(([a, r, st]) => tr([td(b(a)), td(esc(r)), td(esc(st))])),
          ),
        ...chunk(ms.jobs, CONFIRM_ROWS).map((jobs, i) =>
          h2(`MS-11 jobs${i ? " (continued)" : ""}`) +
            table(
              [
                { head: "Order", w: 6 }, { head: "Cable", w: 17 }, { head: "Conductor", w: 11 }, { head: "Core km", w: 7, cls: "r" }, { head: "Dates", w: 11 }, { head: "SFG name", w: 20 },
                { head: "Shape", w: 7 }, { head: "Taping", w: 5 }, { head: "Wires (IS min)", w: 7, cls: "r" }, { head: "Config", w: 9 },
              ],
              jobs.length
                ? jobs.map((j) => tr([td(esc(j.order)), td(esc(j.cable)), td(esc(j.conductor)), td(j.qty.toFixed(2), "r"), td(esc(j.from === j.to ? j.from : `${j.from} – ${j.to}`)), td(esc(j.sfgName || TO_CONFIRM)), td(esc(j.shape)), td(j.taped ? "Yes" : "No"), td(`${j.wires} (${j.wiresMin})`, "r"), td(esc(j.config))]))
                : [tr([`<td colspan="10">${esc("No MS-11 job on this card")}</td>`])],
            ),
        ),
      ]
    : [];

  const partRows = [
    tr([td(b("Summary")), td(esc(m.label("for:Summary", TO_CONFIRM))), td(""), td(""), td(""), td("")]),
    tr([td(b("All machines at a glance")), td(esc(m.label("for:All machines at a glance", TO_CONFIRM))), td(""), td(""), td(""), td("")]),
    tr([td(b("Raw Material Issue")), td(esc(m.label("for:Raw material", m.owner("RM_ISSUE")))), td(""), td(""), td(""), td("")]),
    ...d.r2.sections.map((s) => {
      const ms = machines.filter((mv) => mv.section === s.section);
      const working = ms.filter((mv) => mv.workingDays > 0);
      return tr([td(b(s.title)), td(esc(m.label(`for:${s.section}`, s.head))), num(ms.length), num(working.length), num(ms.reduce((n, mv) => n + mv.jobLines, 0)), td(esc(working.map((mv) => mv.name).join(", ")))]);
    }),
  ];
  const partsTable = table([{ head: "Part", w: 14.6 }, { head: "For", w: 17.4 }, { head: "Machines", w: 6, cls: "c" }, { head: "Working", w: 5.2 }, { head: "Job lines", w: 5.6, cls: "c" }, { head: "Working machines", w: 51.2 }], partRows);

  const reason = (code: string | null, cr: number | null, sfg: number | null) => {
    const text = code ? d.r2.reasons.get(code) : null;
    return text ? esc(text.replace("{crQty}", cr == null ? TO_CONFIRM : cr.toFixed(1)).replace("{sfgQty}", String(sfg ?? 0))) : b(TO_CONFIRM, "co");
  };
  const dash = (n: number) => [tr(Array.from({ length: n }, () => td("–")))];
  const notPlanned = table(
    [{ head: "Customer", w: 18.2 }, { head: "Orders", w: 36.3 }, { head: "Lot", w: 8 }, { head: "Reason code", w: 37.5 }],
    d.notPlanned.length ? d.notPlanned.map((n) => tr([td(esc(n.customer)), td(esc(n.orders)), td(esc(n.lot)), td(reason(n.reasonCode, n.crQty, n.sfgQty))])) : dash(4),
  );

  const CONFIRM_COLS: Col[] = [{ head: "#", w: 3 }, { head: "Machine / order", w: 10.7 }, { head: "Item", w: 41.6 }, { head: "Field", w: 14 }, { head: "Value used", w: 23.6 }, { head: "Who", w: 7.1 }];
  const confirmRows = confirm.map((t, i) =>
    // No machine: the order stands in the first column and what it is about in the second, as the issued card prints it.
    tr([td(String(i + 1)), ...(noMachine(t.machine) ? [t.orderRef.split(" · ")[0], t.orderRef.split(" · ").slice(1).join(" · ")] : [t.machine, t.orderRef]).map((x) => td(esc(x))), td(esc(t.field)), td(esc(t.valueUsed)), td(esc(t.who))]),
  );
  const first = Math.max(2, PAGE2_ROWS - checkRows - partRows.length - Math.max(1, d.notPlanned.length));
  const rest = chunk(confirmRows.slice(first), CONFIRM_ROWS);
  const confirmTitle = "To confirm – values used on this card";
  const bomNote = noBom.length ? sub(`Note: not in ERP BOM, so material for these jobs is not counted: ${noBom.map((t) => `${t.machine} · ${t.orderRef}`).join("; ")}`) : "";

  const at = (v: string | null) => (v ? esc(v) : b(TO_CONFIRM, "co"));
  const sources = table(
    [{ head: "Source", w: 45.1 }, { head: "Used for", w: 39.6 }, { head: "Read at", w: 15.3 }],
    [
      ["SFG dashboard (ERP)", "Order balances – written to Club & Run Orders", at(d.readAt.sfg)],
      ["Club & Run – Lots", "Approved lots · run order", at(d.readAt.club)],
      ["KHG Machines to Run Daily", "Men per shift", at(d.readAt.men)],
      ["SFG dashboard – BOM", "Material kg per km", at(d.readAt.bom)],
      // The read time of the drum sheet is not stored with an issue.
      ["RAW MATERIALS REQUIREMENT sheet", "ACSR FG drum size · m per drum", at(null)],
      [`${m.label("format:plant", "KGP")} card rule set ${d.r2.version}`, "Machines · rates · planning logic", "–"],
      ...(ms
        ? [
            ["Praveen Paul mail 10-Dec-26", "MS-11 / MS-19 configurations and checks", "–"],
            ["SFG conductor name (MD 10-Dec-26)", "Shape (SHAPED = sector, COMPACT = round) · taping (NCWST)", "–"],
            ["IS 8130 Table 2 (MD 10-Dec-26)", "Minimum wires of the conductor", "–"],
          ]
        : []),
    ].map(([s, u, a]) => tr([td(esc(s)), td(esc(u)), td(a)])),
  );

  const head: PageHead = { left: "Summary", forWho: responsible(m), title: "Summary", label: m.label("page:Summary") };
  return doc(m, `Summary – ${cardTitle(m.issue)}`, head, [
    tileRows + actionPanel(actions),
    actionRef(1) + lotCheck + extruderCheck + h2("Parts of this card") + partsTable + h2("Not planned on this card") + notPlanned + h2(confirmTitle) + table(CONFIRM_COLS, confirmRows.length ? confirmRows.slice(0, first) : dash(6)) + (confirmRows.length > first ? "" : bomNote),
    ...ms11Pages.map((html) => actionRef(1) + html),
    ...rest.map((rows, i) => actionRef(1) + (rows.length ? h2(`${confirmTitle} (continued)`) + table(CONFIRM_COLS, rows) : "") + (i === rest.length - 1 ? (confirmRows.length > first ? bomNote : "") + proposed + h2("Sources") + sources : "")),
  ]);
}
