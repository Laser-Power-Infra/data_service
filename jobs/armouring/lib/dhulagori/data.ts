// The read model every page uses: machines assumed from ERP data, their capacity, and the ERP/Grid check.
import { life } from "../cached.ts";
import { db } from "../db.ts";
import { classifyGodown, machineKey } from "./plant.ts";
import { BASES, capacity, DEFAULTS, normalOf, windowStart, type Basis, type Capacity, type DayQty } from "./capacity.ts";
import { compareDays, type DayFigure } from "./compare.ts";

const iso = (d: Date) => d.toISOString().slice(0, 10);

export type Confirm = { confirmed: boolean; by: string; at: Date; note: string | null; value: number | null; basis: string | null };
/** `normal` = the ERP estimate on the basis in force. `inUse` = the MD's own figure, which replaces it; null until he confirms. */
export type MachineCap = { um: string; cap: Capacity; normal: number | null; confirm: Confirm | null; inUse: { value: number; basis: string } | null };
export type Machine = {
  code: string; // ERP godown code
  godown: string;
  name: string;
  series: string;
  plant: string;
  key: string;
  firstDay: string;
  lastDay: string;
  daysAll: number; // production days in all ERP data held
  groups: string[]; // item groups made, most days first
  caps: MachineCap[]; // one per unit of measure
  daily: Map<string, Map<string, number>>; // um -> day -> qty
};
export type Unclear = { code: string; godown: string; reason: string; days: number };
export type GridRow = {
  name: string;
  key: string;
  plant: string;
  machine: Machine | null;
  gridKm: number;
  erpKm: number | null; // null: ERP is not in km for this machine, so not compared
  days: DayFigure[];
  differ: number;
};

// Cached like the Kharagpur reads (lib/cached.ts): read once per change, not on every page view.
export async function plantData() {
  "use cache: remote";
  life();
  const [erp, grid, confirms, runs, set] = await Promise.all([
    db.dgErpProd.findMany({ select: { day: true, godownCode: true, godownName: true, itemGroup: true, um: true, qty: true } }),
    db.dgGridProd.findMany({ select: { day: true, plantCode: true, plantName: true, machineName: true, qtyM: true } }),
    db.dgMachineConfirm.findMany({ orderBy: { at: "asc" } }),
    db.dgSyncRun.findMany({ where: { ok: true }, orderBy: { finishedAt: "desc" }, take: 20 }),
    db.dgCapacitySetting.findFirst({ orderBy: { id: "desc" } }),
  ]);
  const settings = set && BASES.includes(set.basis as Basis) ? { months: set.months, minDays: set.minDays, basis: set.basis as Basis } : DEFAULTS;

  const to = erp.reduce((m, r) => (iso(r.day) > m ? iso(r.day) : m), "");
  const from = to ? windowStart(to, settings.months) : "";

  const lastConfirm = new Map<string, Confirm>();
  for (const c of confirms) lastConfirm.set(`${c.machine}|${c.um}`, { confirmed: c.confirmed, by: c.by, at: c.at, note: c.note, value: c.value, basis: c.basis });

  const machines = new Map<string, Machine>();
  const unclear = new Map<string, Unclear>();
  const groupDays = new Map<string, Map<string, Set<string>>>();
  for (const r of erp) {
    const g = classifyGodown(r.godownCode, r.godownName);
    const day = iso(r.day);
    if (g.kind === "unclear") {
      const u = unclear.get(g.code) ?? { code: g.code, godown: g.godown, reason: g.reason, days: 0 };
      unclear.set(g.code, u);
      continue;
    }
    if (g.kind !== "machine") continue;
    let m = machines.get(g.code);
    if (!m) {
      m = { code: g.code, godown: r.godownName, name: g.name, series: g.series, plant: g.plant, key: g.key, firstDay: day, lastDay: day, daysAll: 0, groups: [], caps: [], daily: new Map() };
      machines.set(g.code, m);
    }
    if (day < m.firstDay) m.firstDay = day;
    if (day > m.lastDay) m.lastDay = day;
    const um = r.um ?? "Unit not known";
    const byDay = m.daily.get(um) ?? new Map<string, number>();
    m.daily.set(um, byDay.set(day, (byDay.get(day) ?? 0) + r.qty));
    const gd = groupDays.get(g.code) ?? new Map<string, Set<string>>();
    groupDays.set(g.code, gd);
    const grp = r.itemGroup ?? "Group not known";
    gd.set(grp, (gd.get(grp) ?? new Set()).add(day));
  }
  // Unclear godowns: count their production days too, so the list shows how much is left out.
  const unclearDays = new Map<string, Set<string>>();
  for (const r of erp) if (unclear.has(r.godownCode)) unclearDays.set(r.godownCode, (unclearDays.get(r.godownCode) ?? new Set()).add(iso(r.day)));
  for (const u of unclear.values()) u.days = unclearDays.get(u.code)?.size ?? 0;

  for (const m of machines.values()) {
    m.daysAll = new Set([...m.daily.values()].flatMap((d) => [...d.keys()])).size;
    m.groups = [...(groupDays.get(m.code) ?? new Map())].sort((a, b) => b[1].size - a[1].size).map(([k]) => k);
    m.caps = [...m.daily]
      .map(([um, d]): MachineCap => {
        const cap = capacity([...d].map(([day, qty]): DayQty => ({ day, qty })), from, to, settings.minDays);
        const confirm = lastConfirm.get(`${m.code}|${um}`) ?? null;
        return { um, cap, normal: normalOf(cap, settings.basis), confirm, inUse: confirm?.confirmed && confirm.value !== null ? { value: confirm.value, basis: confirm.basis ?? "custom" } : null };
      })
      .sort((a, b) => b.cap.workingDays - a.cap.workingDays);
  }

  // ERP vs Grid, over the days Grid covers.
  const gFrom = grid.reduce((m, r) => (!m || iso(r.day) < m ? iso(r.day) : m), "");
  const gTo = grid.reduce((m, r) => (iso(r.day) > m ? iso(r.day) : m), "");
  const byKey = new Map([...machines.values()].map((m) => [m.key, m]));
  const gridMachines = new Map<string, { name: string; plant: string; days: Map<string, number> }>();
  for (const r of grid) {
    const key = machineKey(r.machineName);
    const gm = gridMachines.get(key) ?? { name: r.machineName.toUpperCase(), plant: r.plantCode, days: new Map() };
    gm.days.set(iso(r.day), (gm.days.get(iso(r.day)) ?? 0) + r.qtyM / 1000);
    gridMachines.set(key, gm);
  }
  const gridRows: GridRow[] = [...gridMachines].map(([key, gm]) => {
    const m = byKey.get(key) ?? null;
    const erpKm = m?.daily.get("KM") ?? null;
    const days = erpKm ? compareDays(erpKm, gm.days, gFrom, gTo) : [];
    const sum = (xs: Iterable<number>) => [...xs].reduce((a, b) => a + b, 0);
    return {
      name: gm.name,
      key,
      plant: gm.plant,
      machine: m,
      gridKm: sum(gm.days.values()),
      erpKm: erpKm ? sum([...erpKm].filter(([d]) => d >= gFrom && d <= gTo).map(([, q]) => q)) : null,
      days,
      differ: days.filter((d) => d.differs).length,
    };
  });
  // ERP machines in km that Grid never mentions also differ: Grid has no figure for them.
  for (const m of machines.values()) {
    const erpKm = m.daily.get("KM");
    if (!gridMachines.has(m.key) && erpKm && gFrom) {
      const days = compareDays(erpKm, new Map(), gFrom, gTo);
      if (days.length) gridRows.push({ name: m.name, key: m.key, plant: m.plant, machine: m, gridKm: 0, erpKm: days.reduce((a, d) => a + (d.erp ?? 0), 0), days, differ: days.length });
    }
  }
  gridRows.sort((a, b) => b.differ - a.differ || a.name.localeCompare(b.name));

  const lastRun = (s: string) => runs.find((r) => r.source === s) ?? null;
  return {
    window: { from, to },
    settings,
    gridWindow: { from: gFrom, to: gTo },
    machines: [...machines.values()].sort((a, b) => a.series.localeCompare(b.series) || a.name.localeCompare(b.name, "en", { numeric: true })),
    unclear: [...unclear.values()].sort((a, b) => b.days - a.days),
    gridRows,
    sync: { erp: lastRun("ERP"), grid: lastRun("GRID") },
  };
}

export type PlantData = Awaited<ReturnType<typeof plantData>>;
