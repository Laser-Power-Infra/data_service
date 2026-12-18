import type { ColumnDef, RowsTableDef, TableDef, TableScope } from "./defs.ts";
import type { Row } from "./shared.ts";
import type { Machine } from "../dhulagori/data.ts";
import type { clubData, cachedDgCapacityLog } from "../cached.ts";
import { BASIS_LABEL, MD_BADGE, type Basis } from "../dhulagori/capacity.ts";
import { isStock } from "../club/insight.ts";
import { armourText, COUNT_MAX, machineFor } from "../club/polypark.ts";
import { km } from "../format.ts";

// Tables of the other pages (09-Dec-26 conversion to the server-side table). Registered in TABLES (defs.ts) by one spread.
// The dg-* tables are Dhulagori's own pages: any other plant gets no rows, so Kharagpur and Dhulagori never mix.
// Loaders are imported inside `rows`: they pull in Next and the database, which the plain table tests must not load.

const isDg = (s: TableScope) => s.machine === "DHULAGORI";
const ASSUMED = "Assumed from data";

/** A figure with its unit, as ERP gives it: "2,723.50 kg", "14.20 km". */
export const qu = (v: number | null | undefined, um: string) => (v === null || v === undefined ? "–" : `${km(v, 2)} ${um === "Unit not known" ? "(unit not known)" : um.toLowerCase()}`);

/** IST calendar day of a moment, "YYYY-MM-DD". */
const istDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

const plantData = async () => (await import("../dhulagori/data.ts")).plantData();

const dg = (name: string, title: string, columns: ColumnDef[], defaultSort: RowsTableDef["defaultSort"], defaultSize: RowsTableDef["defaultSize"], rows: (s: TableScope) => Promise<Row[]>): RowsTableDef => ({
  name,
  title,
  columns,
  defaultSort,
  defaultSize,
  rows: async (s) => (isDg(s) ? rows(s) : []),
});

// ---- Row builders (pure, tested in tests/tables/other.test.ts) ----

export const seriesRows = (machines: Pick<Machine, "series" | "plant">[]): Row[] =>
  [...Map.groupBy(machines, (m) => m.series)].map(([series, ms]) => ({
    series,
    machines: ms.length,
    plants: [...new Set(ms.map((m) => m.plant))].sort().join(", "),
    status: ASSUMED,
  }));

export const machineRows = (machines: Machine[]): Row[] =>
  machines.map((m) => ({
    name: m.name,
    series: m.series,
    godown: `${m.code} ${m.godown}`,
    plant: m.plant,
    daysAll: m.daysAll,
    firstDay: m.firstDay,
    lastDay: m.lastDay,
    groups: m.groups.slice(0, 3).join(", "),
    status: ASSUMED,
  }));

export const shutdownRows = (machines: Machine[]): Row[] =>
  machines.flatMap((m) => m.caps.flatMap((c) => c.cap.shutdowns.map((s) => ({ machine: m.name, um: c.um, from: s.from, to: s.to, days: s.days }))));

type LogInput = Awaited<ReturnType<typeof cachedDgCapacityLog>>;

/** Every confirmation and rule-input change, newest first. */
export function logRows([confirms, settings]: LogInput, nameOf: Map<string, string>): Row[] {
  return [
    ...confirms.map((c) => ({
      at: c.at,
      by: c.by,
      what: nameOf.get(c.machine) ?? c.machine,
      change: c.confirmed
        ? `${MD_BADGE[c.basis ?? ""] ?? "Confirmed"}: ${qu(c.value, c.um)} per working day. ERP estimate then: ${qu((c.figures as { normal?: number | null } | null)?.normal, c.um)}`
        : "Confirmation withdrawn: back to the ERP estimate, not confirmed",
      reason: c.note,
    })),
    ...settings.map((s) => ({ at: s.at, by: s.by, what: "Rule inputs", change: `Window ${s.months} months, minimum ${s.minDays} working days, normal = ${BASIS_LABEL[s.basis as Basis] ?? s.basis}`, reason: s.reason })),
  ]
    .sort((a, b) => +b.at - +a.at)
    .map(({ at, ...l }) => ({ day: istDay(at), at: at.toISOString(), ...l }));
}

/** Strip-wire dropdown value that removes a count. */
export const CLEAR_COUNT = "Clear";

type Club = Awaited<ReturnType<typeof clubData>>;

/** Every armoured cable item still to make (PCR-I-01..03): items without a count first, then by item. */
export function stripWireRows(d: Pick<Club, "orders" | "profiles">, counts: Record<string, number>): Row[] {
  return [...Map.groupBy(d.orders.filter((o) => o.cable && !isStock(o)), (o) => o.cable!)]
    .map(([item, orders]) => {
      const ps = orders.map((o) => d.profiles.get(o.prodOrder)!);
      const armour = ps.find((p) => p.pp?.armour)?.pp?.armour ?? null;
      const count = counts[item] ?? null;
      const machine = armour && count ? machineFor(armour, count) : null;
      return {
        item,
        armour: armourText(armour) ?? "Not in the ERP BOM",
        orders: orders.length,
        leftKm: ps.reduce((a, p) => a + (p.pp?.armLeftKm ?? 0), 0),
        count: count === null ? null : String(count),
        machine: machine ?? (count ? "No machine takes it" : "After the count"),
      };
    })
    .sort((a, b) => Number(!!a.count) - Number(!!b.count) || a.item.localeCompare(b.item, "en", { numeric: true }));
}

export const OTHER_TABLES = {
  "dg-series": dg(
    "dg-series",
    "Series",
    [
      { key: "series", label: "Series", kind: "text" },
      { key: "machines", label: "Machines", kind: "number", format: "int" },
      { key: "plants", label: "Plant codes", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
    ],
    { key: "series", dir: "asc" },
    25,
    async () => seriesRows((await plantData()).machines),
  ),
  "dg-machines": dg(
    "dg-machines",
    "Machines",
    [
      { key: "name", label: "Machine", kind: "text" },
      { key: "series", label: "Series", kind: "text" },
      { key: "godown", label: "ERP godown", kind: "text" },
      { key: "plant", label: "Plant", kind: "text" },
      { key: "daysAll", label: "Days of production", kind: "number", format: "int" },
      { key: "firstDay", label: "First day", kind: "day" },
      { key: "lastDay", label: "Last day", kind: "day" },
      { key: "groups", label: "Makes (item group)", kind: "text" },
      { key: "status", label: "Status", kind: "text" },
    ],
    null, // series, then machine name
    25,
    async () => machineRows((await plantData()).machines),
  ),
  "dg-unclear": dg(
    "dg-unclear",
    "Unclear",
    [
      { key: "godown", label: "ERP godown", kind: "text" },
      { key: "reason", label: "Why unclear", kind: "text" },
      { key: "days", label: "Days with production", kind: "number", format: "int" },
    ],
    { key: "days", dir: "desc" },
    10,
    async () => (await plantData()).unclear.map((u) => ({ godown: `${u.code} ${u.godown}`, reason: u.reason, days: u.days })),
  ),
  "dg-shutdowns": dg(
    "dg-shutdowns",
    "Long shutdowns",
    [
      { key: "machine", label: "Machine", kind: "text" },
      { key: "um", label: "Unit", kind: "text" },
      { key: "from", label: "From", kind: "day" },
      { key: "to", label: "To", kind: "day" },
      { key: "days", label: "Days", kind: "number", format: "int" },
    ],
    { key: "days", dir: "desc" },
    10,
    async () => shutdownRows((await plantData()).machines),
  ),
  "dg-capacity-log": dg(
    "dg-capacity-log",
    "Change log",
    [
      { key: "day", label: "Day", kind: "day" },
      { key: "at", label: "Time", kind: "time" },
      { key: "by", label: "Who", kind: "text" },
      { key: "what", label: "What", kind: "text" },
      { key: "change", label: "Change", kind: "text" },
      { key: "reason", label: "Reason", kind: "text" },
    ],
    { key: "at", dir: "desc" },
    10,
    async () => {
      const [{ cachedDgCapacityLog }, d] = await Promise.all([import("../cached.ts"), plantData()]);
      return logRows(await cachedDgCapacityLog(), new Map(d.machines.map((m) => [m.code, m.name])));
    },
  ),
  "dg-strip-wire": dg(
    "dg-strip-wire",
    "Armoured cable items",
    [
      { key: "item", label: "Item", kind: "text" },
      { key: "armour", label: "Armour (ERP BOM)", kind: "text" },
      { key: "orders", label: "Orders", kind: "number", format: "int" },
      { key: "leftKm", label: "Left to armour km", kind: "number", format: "km" },
      { key: "count", label: "Wires / strips", kind: "text", edit: [...Array.from({ length: COUNT_MAX }, (_, n) => String(n + 1)), CLEAR_COUNT] },
      { key: "machine", label: "Armouring machine", kind: "text" },
    ],
    null, // items without a count first
    25,
    async () => {
      const { clubData, cachedPpCounts } = await import("../cached.ts");
      const [d, counts] = await Promise.all([clubData("dhulagori"), cachedPpCounts("dhulagori")]);
      return stripWireRows(d, counts);
    },
  ),
} satisfies Record<string, TableDef>;
