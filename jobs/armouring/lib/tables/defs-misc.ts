import { Prisma } from "../generated/prisma/client.ts";
import type { ColumnDef, RowsTableDef, SqlTableDef, TableDef, TableScope } from "./defs.ts";
import type { Row } from "./shared.ts";
import type { Machine, GridRow } from "../dhulagori/data.ts";
import type { clubData } from "../cached.ts";
import type { PlantId } from "../plants.ts";
import { MD_BADGE } from "../dhulagori/capacity.ts";
import { CODES, routeJobs } from "../dhulagori/conductor-rules.ts";
import { isStock, lateness, suggestLots } from "../club/insight.ts";
import { SFG_ROLES } from "./sfg.ts";
import { rolesWith } from "../access/roles.ts";

// Tables of the Dhulagori, Club & Run, connectors and admin pages (10-Dec-26 conversion to the server-side table). Registered in TABLES (defs.ts) by one spread.
// dg-* tables are Dhulagori's own pages: any other plant gets no rows, so Kharagpur and Dhulagori never mix. club-* and
// connectors read the plant of `scope.machine` (the plant upper-cased). Loaders are imported inside `rows` (they pull in
// Next and the database, which the plain table tests must not load).

/** Typed here so the column literals keep their types (Tone, ColumnKind). */
const rowsDef = (d: RowsTableDef) => d;
const sqlDef = (d: SqlTableDef) => d;

const isDg = (s: TableScope) => s.machine === "DHULAGORI";
const plantOf = async (s: TableScope): Promise<PlantId | null> => {
  const { isPlant } = await import("../plants.ts");
  const p = s.machine.toLowerCase();
  return isPlant(p) ? p : null;
};

const dg = (name: string, title: string, columns: ColumnDef[], defaultSort: RowsTableDef["defaultSort"], defaultSize: RowsTableDef["defaultSize"], rows: (s: TableScope) => Promise<Row[]>): RowsTableDef => ({
  name,
  title,
  columns,
  defaultSort,
  defaultSize,
  rows: async (s) => (isDg(s) ? rows(s) : []),
});

const plantData = async () => (await import("../dhulagori/data.ts")).plantData();
const club = async (s: TableScope) => {
  const p = await plantOf(s);
  return p ? (await import("../cached.ts")).clubData(p) : null;
};

// ---- Row builders (pure, tested in tests/tables/misc.test.ts) ----

/** One row per machine and unit: ERP figures, the capacity in use and the MD's confirmation. */
export function capacityRows(machines: Pick<Machine, "code" | "name" | "series" | "plant" | "caps">[]): Row[] {
  return machines.flatMap((m) =>
    m.caps.map(({ um, cap, normal, confirm, inUse }) => {
      const ok = cap.enough;
      const done = confirm?.confirmed ? confirm : null;
      return {
        key: `${m.code}|${um}`,
        code: m.code,
        machine: m.name,
        series: m.series,
        plant: m.plant,
        um,
        workingDays: cap.workingDays,
        average: ok ? cap.average : null,
        median: ok ? cap.median : null,
        best: ok ? (cap.best?.qty ?? null) : null,
        bestDay: ok ? (cap.best?.day ?? null) : null,
        estimate: ok ? "ERP" : "Not enough data",
        normal: ok ? normal : null,
        // The MD's figure once confirmed; the ERP estimate until then.
        inUse: inUse?.value ?? (ok ? normal : null),
        inUseFrom: inUse ? (MD_BADGE[inUse.basis] ?? "MD confirmed") : ok ? "ERP estimate" : null,
        md: done ? "Confirmed" : "Not confirmed",
        by: done?.by ?? null,
        at: done?.at.toISOString() ?? null,
        reason: done?.note ?? null,
        enough: ok,
        confirmed: inUse !== null,
      };
    }),
  );
}

export const checkResult = (r: Pick<GridRow, "erpKm" | "differ">) => (r.erpKm === null ? "Not compared" : r.differ ? `Differs` : "Match");

/** ERP vs Grid per machine. */
export const checkRows = (rows: GridRow[]): Row[] =>
  rows.map((r) => ({ key: r.key, name: r.name, plant: r.plant, erpMachine: r.machine !== null, erpKm: r.erpKm, gridKm: r.gridKm, differ: r.differ, result: checkResult(r) }));

/** ERP vs Grid day by day, every machine. */
export const checkDayRows = (rows: Pick<GridRow, "key" | "name" | "plant" | "days">[]): Row[] =>
  rows.flatMap((r) =>
    r.days.map((x) => ({ key: `${r.key}|${x.day}`, machine: r.name, plant: r.plant, day: x.day, erp: x.erp, grid: x.grid, gap: x.erp !== null && x.grid !== null ? x.grid - x.erp : null, differs: x.differs ? "Differs" : null })),
  );

/** Read per request, not cached: a rule change shows at once (small reads). */
const conductor = async () => {
  const { dbFor } = await import("../db.ts");
  const { latestConductorRules, loadConductorJobs } = await import("../dhulagori/conductor-rules.ts");
  const db = dbFor("dhulagori");
  const [set, stored] = await Promise.all([latestConductorRules(db), loadConductorJobs(db)]);
  return { set, stored };
};
type Conductor = Awaited<ReturnType<typeof conductor>>;
const range = (lo: number | null, hi: number | null, unit: string) => (lo === null && hi === null ? "Any" : lo === null ? `≤ ${hi}${unit}` : hi === null ? `≥ ${lo}${unit}` : `${lo} – ${hi}${unit}`);
export const itemType = (t: string) => (t === "ANY" ? "Any" : t.replaceAll("_", " ").toLowerCase().replace(/^\w/, (c) => c.toUpperCase()));

export const conductorRuleRows = (set: Pick<Conductor["set"], "rules">): Row[] =>
  set.rules.map((r, i) => ({
    n: i + 1,
    machine: r.machine,
    priority: r.priority,
    itemType: r.item_type.map(itemType).join(", "),
    strands: range(r.strands_min, r.strands_max, ""),
    size: range(r.sqmm_min, r.sqmm_max, " sq mm"),
    when: r.condition === "always" ? "Always" : "Only when MST-1 has no priority 1 job waiting",
  }));

export const conductorJobRows = (jobs: ReturnType<typeof routeJobs>): Row[] =>
  jobs.map((j) => ({ key: `${j.prodOrder}|${j.item}`, prodOrder: j.prodOrder, item: j.item, itemType: itemType(j.itemType), strands: j.strands, sqmm: j.sqmm, balance: j.balance, unit: j.unit, allowed: j.allowed.join(", ") || null, machine: j.machine, code: j.code }));

type Club = Awaited<ReturnType<typeof clubData>>;
export const ON_TIME = { ok: "Before customer date", warn: "Up to 5 days late", late: "More than 5 days late" } as const;

/** Expected delivery plan: every order still to make (not given from stock), in run order of its lot. */
export function deliveryRows(d: Pick<Club, "orders" | "profiles" | "etas" | "drums" | "prev" | "views">) {
  return d.orders
    .filter((o) => !isStock(o) && d.etas.has(o.prodOrder))
    .map((o) => {
      const p = d.profiles.get(o.prodOrder)!;
      const e = d.etas.get(o.prodOrder)!;
      const cust = o.customerDate?.toISOString().slice(0, 10) ?? null;
      const late = lateness(e.fgReady, cust);
      const was = d.prev.get(o.prodOrder);
      const dn = d.drums.filter((x) => x.prodOrder === o.prodOrder);
      return {
        rank: d.views.find((v) => v.lotNo === o.lotNo)?.runOrder ?? 1e9,
        inLot: o.runOrderInLot ?? 0,
        party: o.party,
        prodOrder: o.prodOrder,
        cable: o.cable,
        product: p.product,
        km: p.leftKm,
        lot: o.lotNo ?? "No lot",
        status: e.note ?? p.pending,
        conductorEnd: e.conductorEnd,
        armouringEnd: e.armouringEnd,
        fgReady: e.fgReady,
        estimated: e.estimated,
        moved: was && e.fgReady ? Math.round((Date.parse(e.fgReady) - Date.parse(was)) / 86_400_000) : 0,
        customerDate: cust,
        gap: late.days,
        onTime: late.tone ? ON_TIME[late.tone] : null,
        drums: !dn.length ? null : dn.some((x) => /not known/i.test(x.drumSize)) ? "Size not known" : dn.some((x) => x.late) ? "Late" : "Yes",
      };
    })
    .sort((a, b) => a.rank - b.rank || a.inLot - b.inLot)
    .map(({ rank: _r, inLot: _i, ...r }) => r);
}

/** The checks of every lot proposed for one inbox order, lot by lot. */
export function inboxCheckRows(d: Pick<Club, "orders" | "profiles" | "views" | "etas">, prodOrder: string): Row[] {
  const p = d.profiles.get(prodOrder);
  if (!p) return [];
  return suggestLots(p, d.views, d.orders, d.profiles, d.etas).flatMap((s) =>
    s.checks.map((c) => ({
      key: `${s.lotNo}|${c.code}`,
      lot: s.lotNo,
      check: c.blocking ? c.label : `${c.label} (where possible)`,
      result: c.ok ? "Pass" : c.blocking ? "Fails" : "Fails, where possible",
      order: c.order,
      lotValue: c.lot,
    })),
  );
}

/** Orders on hold in no lot, and orders with nothing left at Kharagpur in no lot. */
export const heldRows = (d: Pick<Club, "orders">): Row[] => d.orders.filter((o) => o.onHold && !o.lotNo).map((o) => ({ prodOrder: o.prodOrder, party: o.party, cable: o.cable }));
export const doneNoLotRows = (d: Pick<Club, "orders" | "profiles">): Row[] =>
  d.orders.filter((o) => !o.lotNo && !isStock(o) && d.profiles.get(o.prodOrder)?.pending === "Done").map((o) => ({ prodOrder: o.prodOrder, party: o.party, cable: o.cable }));

/** The sheets the sync reads, as the connectors page lists them. */
async function connectorRows(plant: PlantId): Promise<Row[]> {
  const [{ dbFor }, { SHEETS }, { ROSTER_TITLE, S6, S10 }, { DRUM_SHEETS }, { PLANTS }] = await Promise.all([
    import("../db.ts"),
    import("../cards/sources.ts"),
    import("../cards/build-labour.ts"),
    import("../cards/build-drums.ts"),
    import("../plants.ts"),
  ]);
  if (!PLANTS[plant].sources) return [];
  const db = dbFor(plant);
  const [last, roster] = await Promise.all([
    db.syncRun.groupBy({ by: ["source"], where: { ok: true }, _max: { at: true } }),
    db.syncRun.findFirst({ where: { source: "S5", ok: true }, orderBy: { at: "desc" }, select: { tab: true } }),
  ]);
  const at = new Map(last.map((r) => [r.source, r._max.at]));
  const sheet = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit`;
  const sources = [
    { code: "S4", name: SHEETS.S4.name, href: sheet(SHEETS.S4.id), use: "Machines and men per shift" },
    // The roster's ID changes with every revision: the sync takes the newest sheet with this text in its title.
    { code: "S5", name: roster?.tab ?? `Newest sheet titled “${ROSTER_TITLE}”`, href: `https://drive.google.com/drive/search?q=${encodeURIComponent(ROSTER_TITLE)}`, use: "Machine roster" },
    { code: "S6", name: S6.name, href: sheet(S6.id), use: "Skills" },
    { code: "S7", name: DRUM_SHEETS.S7.name, href: sheet(DRUM_SHEETS.S7.id), use: "Drum stock and flanges, by drum code" },
    process.env.SFG_DATA_API_URL
      ? { code: "SFG clone", name: "SFG Data API (sfg tables) + SFG clone (ED production, split lines)", href: process.env.SFG_DATA_API_URL, use: "Order lines, done qty, BOM, FG drums, ERP RM stock" }
      : { code: "SFG clone", name: "SFG clone (LAN snapshot of laser-sfg)", href: process.env.SFG_CLONE_URL ?? "#", use: "Order lines, BOM, FG drums, ERP RM stock" },
    { code: "S10", name: S10.name, href: sheet(S10.id), use: "Punch blocked list" },
  ];
  const tender = plant === "kgp" ? await (await import("../tender/sync/connectors.ts")).tenderConnectorRows(db) : []; // tender tables live in Kharagpur's database
  return [...sources.map((s) => ({ ...s, at: at.get(s.code)?.toISOString() ?? null })), ...tender];
}

const orderCols: ColumnDef[] = [
  { key: "prodOrder", label: "Order", kind: "text" },
  { key: "party", label: "Party", kind: "text" },
  { key: "cable", label: "Cable", kind: "text" },
];

export const MISC_TABLES = {
  "dg-capacity": dg(
    "dg-capacity",
    "Capacity per machine",
    [
      { key: "key", label: "Key", kind: "text", hidden: true },
      { key: "code", label: "Code", kind: "text", hidden: true },
      { key: "enough", label: "Enough data", kind: "bool", hidden: true },
      { key: "confirmed", label: "Confirmed", kind: "bool", hidden: true },
      { key: "machine", label: "Machine", kind: "text" },
      { key: "series", label: "Series", kind: "text" },
      { key: "plant", label: "Plant", kind: "text" },
      { key: "um", label: "Unit", kind: "text" },
      { key: "workingDays", label: "Working days used", kind: "number", format: "int" },
      { key: "average", label: "Average", kind: "number", format: "km" },
      { key: "median", label: "Median", kind: "number", format: "km" },
      { key: "best", label: "Best day", kind: "number", format: "km" },
      { key: "bestDay", label: "Best day on", kind: "day" },
      { key: "estimate", label: "Estimate", kind: "text", tones: { ERP: "accent", "Not enough data": "neutral" } },
      { key: "normal", label: "ERP estimate", kind: "number", format: "km" },
      { key: "inUse", label: "Capacity in use", kind: "number", format: "km" },
      { key: "inUseFrom", label: "In use from", kind: "text", tones: { "ERP estimate": "neutral", [MD_BADGE.entered]: "accent", [MD_BADGE.normal]: "good", [MD_BADGE.best]: "good", [MD_BADGE.custom]: "good" } },
      { key: "md", label: "MD", kind: "text", tones: { Confirmed: "good", "Not confirmed": "warning" } },
      { key: "by", label: "Confirmed by", kind: "text" },
      { key: "at", label: "Confirmed at", kind: "time" },
      { key: "reason", label: "Reason", kind: "text" },
    ],
    null, // series, then machine name
    25,
    async () => capacityRows((await plantData()).machines),
  ),
  "dg-check": dg(
    "dg-check",
    "ERP vs Grid per machine",
    [
      { key: "key", label: "Key", kind: "text", hidden: true },
      { key: "name", label: "Machine (as named in Grid)", kind: "text" },
      { key: "plant", label: "Plant", kind: "text" },
      { key: "erpMachine", label: "ERP machine", kind: "bool", words: ["Found", "No ERP machine: unclear or no WIP godown"] },
      { key: "erpKm", label: "ERP km", kind: "number", format: "km" },
      { key: "gridKm", label: "Grid km", kind: "number", format: "km" },
      { key: "differ", label: "Days that differ", kind: "number", format: "int" },
      { key: "result", label: "Result", kind: "text", tones: { Match: "good", Differs: "warning", "Not compared": "neutral" } },
    ],
    null,
    25,
    async () => checkRows((await plantData()).gridRows),
  ),
  "dg-check-days": dg(
    "dg-check-days",
    "ERP vs Grid day by day",
    [
      { key: "key", label: "Key", kind: "text", hidden: true },
      { key: "machine", label: "Machine (as named in Grid)", kind: "text" },
      { key: "plant", label: "Plant", kind: "text" },
      { key: "day", label: "Day", kind: "day" },
      { key: "erp", label: "ERP km", kind: "number", format: "km" },
      { key: "grid", label: "Grid km", kind: "number", format: "km" },
      { key: "gap", label: "Gap km", kind: "number", format: "km" },
      { key: "differs", label: "Differs", kind: "text", tones: { Differs: "warning" } },
    ],
    null,
    25,
    async () => checkDayRows((await plantData()).gridRows),
  ),
  "dg-conductor-rules": dg(
    "dg-conductor-rules",
    "Conductor machine rules",
    [
      { key: "n", label: "#", kind: "number", format: "int" },
      { key: "machine", label: "Machine", kind: "text" },
      { key: "priority", label: "Priority", kind: "number", format: "int" },
      { key: "itemType", label: "Item type", kind: "text" },
      { key: "strands", label: "Strands", kind: "text" },
      { key: "size", label: "Size", kind: "text" },
      { key: "when", label: "When", kind: "text" },
    ],
    { key: "n", dir: "asc" },
    10,
    async () => conductorRuleRows((await conductor()).set),
  ),
  "dg-conductor-jobs": dg(
    "dg-conductor-jobs",
    "Conductor jobs and their machine",
    [
      { key: "key", label: "Key", kind: "text", hidden: true },
      { key: "prodOrder", label: "Order", kind: "text" },
      { key: "item", label: "Conductor (ERP)", kind: "text" },
      { key: "itemType", label: "Item type", kind: "text" },
      { key: "strands", label: "Strands", kind: "number", format: "int" },
      { key: "sqmm", label: "Size sq mm", kind: "number", format: "plain" },
      { key: "balance", label: "Balance", kind: "number", format: "km" },
      { key: "unit", label: "Unit", kind: "text" },
      { key: "allowed", label: "Allowed machines", kind: "text" },
      { key: "machine", label: "Machine", kind: "text" },
      { key: "code", label: "Code", kind: "text", tones: Object.fromEntries(Object.values(CODES).map((c) => [c, "warning" as const])) },
    ],
    null,
    25,
    async () => {
      const { set, stored } = await conductor();
      return stored ? conductorJobRows(routeJobs(stored.jobs, set)) : [];
    },
  ),
  "club-delivery": rowsDef({
    name: "club-delivery",
    title: "Expected delivery plan",
    columns: [
      { key: "party", label: "Party", kind: "text" },
      { key: "prodOrder", label: "Order", kind: "text" },
      { key: "cable", label: "Cable", kind: "text" },
      { key: "product", label: "Product", kind: "text" },
      { key: "km", label: "km left", kind: "number", format: "plain" },
      { key: "lot", label: "Lot", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
      { key: "conductorEnd", label: "Conductor ends", kind: "day" },
      { key: "armouringEnd", label: "Armouring ends", kind: "day" },
      { key: "fgReady", label: "FG ready", kind: "day" },
      { key: "estimated", label: "FG date", kind: "bool", words: ["Estimated", "On the cards"] },
      { key: "moved", label: "Moved since yesterday (days)", kind: "number", format: "int" },
      { key: "customerDate", label: "Customer date", kind: "day" },
      { key: "gap", label: "Gap (days late)", kind: "number", format: "int" },
      { key: "onTime", label: "On time", kind: "text", tones: { [ON_TIME.ok]: "good", [ON_TIME.warn]: "warning", [ON_TIME.late]: "critical" } },
      { key: "drums", label: "Drums", kind: "text", tones: { Yes: "good", Late: "warning", "Size not known": "warning" } },
    ],
    defaultSort: null, // run order of the lots
    defaultSize: 25,
    rows: async (s) => {
      const d = await club(s);
      return d ? deliveryRows(d) : [];
    },
  }),
  "club-inbox-checks": rowsDef({
    name: "club-inbox-checks",
    title: "Lot checks",
    columns: [
      { key: "key", label: "Key", kind: "text", hidden: true },
      { key: "lot", label: "Lot proposed", kind: "text" },
      { key: "check", label: "Check", kind: "text" },
      { key: "result", label: "Result", kind: "text", tones: { Pass: "good", Fails: "critical", "Fails, where possible": "warning" } },
      { key: "order", label: "Order", kind: "text" },
      { key: "lotValue", label: "Lot", kind: "text" },
    ],
    defaultSort: null, // lot by lot, checks in rule order
    defaultSize: 25,
    rows: async (s) => {
      const d = await club(s);
      return d && s.key ? inboxCheckRows(d, s.key) : [];
    },
  }),
  "club-held": rowsDef({
    name: "club-held",
    title: "Held",
    columns: orderCols,
    defaultSort: { key: "prodOrder", dir: "asc" },
    defaultSize: 10,
    rows: async (s) => {
      const d = await club(s);
      return d ? heldRows(d) : [];
    },
  }),
  "club-done-no-lot": rowsDef({
    name: "club-done-no-lot",
    title: "Nothing left at Kharagpur, in no lot",
    columns: orderCols,
    defaultSort: { key: "prodOrder", dir: "asc" },
    defaultSize: 10,
    rows: async (s) => {
      const d = await club(s);
      return d ? doneNoLotRows(d) : [];
    },
  }),
  connectors: rowsDef({
    name: "connectors",
    title: "Connected sheets",
    columns: [
      { key: "code", label: "Source", kind: "text" },
      { key: "href", label: "Link", kind: "text", hidden: true },
      { key: "name", label: "Sheet", kind: "text" },
      { key: "use", label: "Used for", kind: "text" },
      { key: "at", label: "Last refreshed", kind: "time" },
    ],
    defaultSort: null,
    defaultSize: 10,
    rows: async (s) => {
      const p = await plantOf(s);
      return p ? connectorRows(p) : [];
    },
  }),
  "sfg-sources": sqlDef({
    name: "sfg-sources",
    title: "SFG tables",
    roles: SFG_ROLES,
    // Schema "sfg" exists only once the SFG sync has run; the page shows an empty note until then.
    source: () => Prisma.sql`(SELECT name, coalesce(title, name) AS title, rows, file_at AS "fileAt" FROM sfg._sources) t`,
    columns: [
      { key: "title", label: "Table", kind: "text" },
      { key: "name", label: "Name in SFG", kind: "text" },
      { key: "rows", label: "Rows", kind: "number", format: "int" },
      { key: "fileAt", label: "Loaded in SFG", kind: "time" },
    ],
    defaultOrder: Prisma.sql`"title" ASC`,
    defaultSort: { key: "title", dir: "asc" },
    tiebreak: Prisma.sql`"name" ASC`,
    defaultSize: 25,
  }),
  // Developer panel (/dev/access, user 15-Dec-26): one row per person; the row opens their sheet with everything it needs
  // (grants as "page:r|w" pairs), so the sheet shows at once. Read by developers only (lib/access/pages.ts tablePages).
  "dev-access": sqlDef({
    name: "dev-access",
    title: "People",
    roles: ["developer"],
    source: () => Prisma.sql`(
      SELECT u.id, coalesce(u.name, u.email) AS name, u.email, u.image, u.role::text AS role, u.last_login_at AS "lastLoginAt",
             CASE WHEN u.last_login_at IS NULL THEN 'Not signed in yet'
                  WHEN u.password_hash IS NOT NULL AND u.last_provider = 'google' THEN 'Google and password'
                  WHEN u.last_provider = 'google' OR u.password_hash IS NULL THEN 'Google'
                  ELSE 'Password' END AS "signIn",
             u.password_hash IS NOT NULL AS "hasPassword",
             CASE WHEN u.role = 'developer' THEN -1 ELSE (SELECT count(*) FROM page_access p WHERE p.user_id = u.id) END::int AS pages,
             (SELECT count(*) FROM page_access p WHERE p.user_id = u.id AND p.write)::int AS writes,
             (SELECT string_agg(p.page || ':' || CASE WHEN p.write THEN 'w' ELSE 'r' END, ',') FROM page_access p WHERE p.user_id = u.id) AS grants
      FROM users u) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "image", label: "Picture", kind: "text", hidden: true },
      { key: "grants", label: "Grants", kind: "text", hidden: true },
      { key: "writes", label: "Can change", kind: "number", hidden: true },
      { key: "hasPassword", label: "Has password", kind: "bool", hidden: true },
      { key: "name", label: "Person", kind: "text", width: 260 },
      { key: "email", label: "Email", kind: "text", width: 240 },
      { key: "role", label: "Role", kind: "text", width: 210 },
      { key: "signIn", label: "Signs in with", kind: "text", width: 210 },
      { key: "pages", label: "Pages", kind: "number", width: 230 },
      { key: "lastLoginAt", label: "Last sign-in", kind: "time", width: 150 },
    ],
    defaultOrder: Prisma.sql`"lastLoginAt" DESC NULLS LAST`,
    defaultSort: { key: "lastLoginAt", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 50,
  }),
  "admin-users": sqlDef({
    name: "admin-users",
    title: "Users",
    roles: ["admin"],
    source: () => Prisma.sql`(
      SELECT id, coalesce(name, email) AS name, email, last_login_at AS "lastLoginAt", role::text AS role,
             array_to_string(factory_rights, ',') AS "factoryRights", factory_custom AS "factoryCustom"
      FROM users) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "factoryRights", label: "Factory rights list", kind: "text", hidden: true },
      { key: "name", label: "User", kind: "text" },
      { key: "email", label: "Email", kind: "text" },
      { key: "lastLoginAt", label: "Last sign-in", kind: "time" },
      { key: "role", label: "Role", kind: "text" },
      { key: "factoryCustom", label: "Factory rights", kind: "bool", words: ["Own list", "Same as role"] },
    ],
    defaultOrder: Prisma.sql`"email" ASC`,
    defaultSort: { key: "email", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  "admin-assistant": sqlDef({
    name: "admin-assistant",
    title: "Questions the assistant could not answer",
    roles: ["admin"],
    source: () => Prisma.sql`(
      SELECT l.id::text AS id, to_char(l.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, l.at, coalesce(u.email, l.user_id) AS who,
             l.role, l.path, l.source || coalesce(' (' || l.lang || ')', '') AS source, l.question
      FROM assistant_log l LEFT JOIN users u ON u.id = l.user_id WHERE l.matched IS NULL) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "day", label: "Day", kind: "day" },
      { key: "at", label: "When", kind: "time" },
      { key: "who", label: "Who", kind: "text" },
      { key: "role", label: "Role", kind: "text" },
      { key: "path", label: "Page", kind: "text" },
      { key: "source", label: "Spoken / typed", kind: "text" },
      { key: "question", label: "Question", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"at" DESC`,
    defaultSort: { key: "at", dir: "desc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
  // The usage log (lib/access/usage.ts), newest first: filters by user, kind, screen and day.
  "admin-usage": sqlDef({
    name: "admin-usage",
    title: "Usage log",
    roles: rolesWith("view.usage"),
    source: () => Prisma.sql`(
      SELECT id::text AS id, to_char(at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, at, who, email,
             CASE kind WHEN 'login' THEN 'Sign-in' WHEN 'view' THEN 'Page view' ELSE 'Change' END AS kind,
             screen, what, field, old_value AS "oldValue", new_value AS "newValue"
      FROM usage_log) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "day", label: "Day", kind: "day" },
      { key: "at", label: "When", kind: "time" },
      { key: "who", label: "Who", kind: "text" },
      { key: "email", label: "Email", kind: "text" },
      { key: "kind", label: "Kind", kind: "text", tones: { "Sign-in": "accent", "Page view": "neutral", Change: "warning" } },
      { key: "screen", label: "Screen", kind: "text" },
      { key: "what", label: "What", kind: "text" },
      { key: "field", label: "Field", kind: "text" },
      { key: "oldValue", label: "Old value", kind: "text" },
      { key: "newValue", label: "New value", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"at" DESC`,
    defaultSort: { key: "at", dir: "desc" },
    tiebreak: Prisma.sql`"id" DESC`,
    defaultSize: 50,
  }),
  // The WhatsApp log (lib/tender/whatsapp-log.ts), newest first. "Target price read" is target-offer.ts's reading of the same words (audit_log TARGET).
  "admin-whatsapp": sqlDef({
    name: "admin-whatsapp",
    title: "WhatsApp log",
    roles: rolesWith("edit.users"),
    source: () => Prisma.sql`(
      SELECT w.id::text AS id, to_char(w.at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day, w.at,
             CASE w.direction WHEN 'sent' THEN 'Sent' ELSE 'Received' END AS direction, w.person, w.phone, w.docket, e.party_name AS party,
             CASE WHEN w.direction = 'received' THEN 'Reply'
                  WHEN w.text LIKE '*ESCALATED%' THEN 'Follow-up, escalated'
                  WHEN w.text LIKE '*Follow-up needed:%(target price)*%' OR w.text LIKE 'Text not kept%Target price question%' THEN 'Target price question'
                  WHEN w.text LIKE '*Follow-up needed:%' OR w.text LIKE 'Text not kept%' THEN 'Follow-up'
                  WHEN w.text LIKE '*Target price%' THEN 'Target price, to manager'
                  WHEN w.text LIKE '*Enquiry follow-up: please check*%' THEN 'Please check, to manager'
                  WHEN w.text LIKE '*Enquiries without a quotation number%' THEN 'No quotation number, to manager'
                  ELSE 'Other' END AS type,
             w.text, CASE WHEN w.ok THEN 'OK' ELSE 'Failed' END AS ok, w.result,
             CASE w.verdict WHEN 'update' THEN 'Clear status' WHEN 'no_response' THEN 'Client not reached' WHEN 'issue' THEN 'Problem or pending' WHEN 'no_reply' THEN 'No information' ELSE w.verdict END AS verdict,
             w.ai_status AS "aiStatus", w.ai_note AS "aiNote", initcap(w.reverse_auction) AS "reverseAuction", w.lost_still_scope AS "lostStillScope", w.no_contact AS "noContact", tp.target
      FROM whatsapp_log w
      LEFT JOIN LATERAL (SELECT party_name FROM enquiry WHERE docket_no = w.docket) e ON true
      LEFT JOIN LATERAL (
        SELECT CASE WHEN jsonb_typeof(b.changes->'target') IS DISTINCT FROM 'object' THEN 'Not a target price'
                    ELSE (b.changes->'target'->>'low') || CASE WHEN b.changes->'target'->>'high' <> b.changes->'target'->>'low' THEN ' to ' || (b.changes->'target'->>'high') ELSE '' END
                      || CASE WHEN (b.changes->'target'->>'noUnit')::boolean THEN ', unit not stated' ELSE ' rupees, ' || replace(b.changes->'target'->>'basis', '_', ' ') END
                      || coalesce(', ' || (b.changes->'target'->>'terms'), '') || CASE WHEN (b.changes->'target'->>'paymentTerms')::boolean THEN ', payment terms asked' ELSE '' END END AS target
          FROM audit_log a JOIN audit_log b ON b.table_name = 'enquiry' AND b.pk = a.pk AND b.action = 'TARGET' AND b.changes->>'status' = a.id::text
         WHERE w.direction = 'received' AND a.table_name = 'SmartsheetTender' AND a.pk = w.docket AND btrim(a.changes->'status'->>'new') = btrim(w.text)
         ORDER BY b.id DESC LIMIT 1) tp ON true) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "day", label: "Day", kind: "day" },
      { key: "at", label: "When", kind: "time" },
      { key: "direction", label: "Sent / received", kind: "text", tones: { Sent: "neutral", Received: "accent" } },
      { key: "person", label: "Person", kind: "text" },
      { key: "phone", label: "Phone", kind: "text", format: "phone" },
      { key: "docket", label: "Docket", kind: "text", copy: true },
      { key: "party", label: "Party", kind: "text" },
      { key: "type", label: "Type", kind: "text" },
      { key: "text", label: "Message", kind: "text", wrap: true },
      { key: "verdict", label: "AI: reply is", kind: "text", tones: { "Clear status": "good", "Client not reached": "warning", "Problem or pending": "critical", "No information": "neutral" } },
      { key: "aiNote", label: "AI: why", kind: "text", wrap: true },
      { key: "aiStatus", label: "AI: status in short", kind: "text", wrap: true },
      { key: "target", label: "AI: target price read", kind: "text", wrap: true },
      { key: "reverseAuction", label: "AI: reverse auction", kind: "text" },
      { key: "lostStillScope", label: "AI: lost / still scope", kind: "text" },
      { key: "noContact", label: "AI: no contact number", kind: "bool" },
      { key: "ok", label: "OK / failed", kind: "text", tones: { OK: "good", Failed: "critical" } },
      { key: "result", label: "What happened", kind: "text", wrap: true },
    ],
    defaultOrder: Prisma.sql`"at" DESC`,
    defaultSort: { key: "at", dir: "desc" },
    tiebreak: Prisma.sql`"id" DESC`,
    defaultSize: 50,
  }),
} satisfies Record<string, TableDef>;
