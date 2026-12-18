// Who holds each item: the ERP employee master (Oracle EMP_MASTER) from the SFG Data API, table oracle_f0e2d745,
// read-only. Maps quotation OUR_STAFF_MASTER_CODE and contract EMPM_CODE / EMP_CODE to a name, function and position.
// Only work fields are kept: no mobile, card no., joining date, shift or any other personal data. Laser (entity LP)
// only; UIC (UI) and GMD (GM) staff are left out.
import { readTable } from "../../dhulagori/source.ts";
import { text } from "./util.ts";

export const EMPLOYEE_TABLE = "oracle_f0e2d745"; // Oracle: EMP_MASTER

export type Employee = {
  empCode: string;
  name: string;
  department: string | null; // DEPT_NAME: MARKETING, EXECUTION, COMMERCIAL …
  designation: string | null; // DESIG_NAME: VICE PRESIDENT, MANAGER …
  costCentre: string | null; // COST_NAME: where the person sits (e.g. LCPP - MANUFACTURING -HO)
  category: string | null; // STAFF / LABOUR
};

export function parseEmployees(rows: Record<string, string | null>[]): Employee[] {
  const out = new Map<string, Employee>();
  for (const r of rows) {
    const empCode = text(r.EMP_CODE);
    const name = text(r.EMP_NAME);
    if (!empCode || !name || (text(r.ENTITY_CODE) ?? "LP") !== "LP") continue;
    out.set(empCode, { empCode, name, department: text(r.DEPT_NAME), designation: text(r.DESIG_NAME), costCentre: text(r.COST_NAME), category: text(r.CATEGORY) });
  }
  return [...out.values()];
}

/** LAN only. */
export async function readEmployees(read: (table: string) => Promise<Record<string, string | null>[]> = readTable) {
  return parseEmployees(await read(EMPLOYEE_TABLE));
}

/** Code → employee; codes come as numbers or text ("10022" / 10022). */
export function employeeLookup(list: Employee[]) {
  const m = new Map(list.map((e) => [e.empCode, e]));
  return (code: unknown) => (code === null || code === undefined ? null : (m.get(String(code).trim()) ?? null));
}
