// ERP (master) against Grid (cross-check), machine by machine and day by day (MD's mail, point 2).

/** ERP and Grid differ when the gap is over this share of the ERP figure. shortcut: our call, MD may change it. */
export const DIFF_SHARE = 0.02;

export type DayFigure = { day: string; erp: number | null; grid: number | null; differs: boolean };

/** Both figures in km. A day with a figure on one side only also differs. */
export function compareDays(erp: Map<string, number>, grid: Map<string, number>, from: string, to: string): DayFigure[] {
  const days = [...new Set([...erp.keys(), ...grid.keys()])].filter((d) => d >= from && d <= to).sort();
  return days.map((day) => {
    const e = erp.get(day) ?? null;
    const g = grid.get(day) ?? null;
    const differs = e === null || g === null ? true : Math.abs(e - g) > Math.max(DIFF_SHARE * Math.abs(e), 0.001);
    return { day, erp: e, grid: g, differs };
  });
}
