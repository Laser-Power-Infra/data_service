// Production Cards folder access (MD 12-Dec-26): who sees which parts, and every change with its date. Admin and directors only.
import type { ColumnDef, RowsTableDef } from "./defs.ts";
import type { Row } from "./shared.ts";
import { PARTS } from "../cards/parts/defaults.ts";

const ROLES = ["admin", "director"] as const;
const label = (keys: string[]) => (keys.includes("*") ? "All parts" : keys.map((k) => PARTS.find((p) => p.key === k)?.name.replace(/^Part (\d+) – .*$/, "Part $1") ?? k).join(" · "));
const mlabel = (xs: string[]) => (xs.includes("*") ? "All machines" : xs.join(", ") || "–");
const def = (name: string, title: string, columns: ColumnDef[], defaultSort: RowsTableDef["defaultSort"], rows: () => Promise<Row[]>): RowsTableDef => ({ name, title, columns, defaultSort, defaultSize: 25, roles: ROLES, rows });

export const CARD_ACCESS_TABLES = {
  "card-access": def(
    "card-access",
    "Production Cards access",
    [
      { key: "name", label: "Name", kind: "text" },
      { key: "email", label: "Email ID (login)", kind: "text" },
      { key: "parts", label: "Parts", kind: "text" },
      { key: "machines", label: "Plan vs Actual machines", kind: "text" },
      { key: "note", label: "Note", kind: "text" },
      { key: "updatedBy", label: "Changed by", kind: "text" },
      { key: "updatedAt", label: "Changed on", kind: "time" },
    ],
    { key: "name", dir: "asc" },
    async () => {
      const { db } = await import("../db.ts");
      return (await db.cardAccess.findMany()).map((r) => ({ name: r.name, email: r.email, parts: label(r.parts), machines: mlabel(r.pvaMachines), note: r.note, updatedBy: r.updatedBy, updatedAt: r.updatedAt.toISOString() }));
    },
  ),
  "card-access-log": def(
    "card-access-log",
    "Access changes",
    [
      { key: "at", label: "Date", kind: "time" },
      { key: "email", label: "Email ID", kind: "text" },
      { key: "before", label: "Before", kind: "text" },
      { key: "after", label: "After", kind: "text" },
      { key: "by", label: "By", kind: "text" },
    ],
    { key: "at", dir: "desc" },
    async () => {
      const { db } = await import("../db.ts");
      return (await db.cardAccessLog.findMany({ orderBy: { at: "desc" }, take: 2000 })).map((r) => ({ at: r.at.toISOString(), email: r.email, before: r.oldParts.length || r.oldMachines.length ? `${label(r.oldParts)}${r.oldMachines.length ? ` · machines ${mlabel(r.oldMachines)}` : ""}` : "–", after: r.newParts.length || r.newMachines.length ? `${label(r.newParts)}${r.newMachines.length ? ` · machines ${mlabel(r.newMachines)}` : ""}` : "Removed", by: r.by }));
    },
  ),
};
