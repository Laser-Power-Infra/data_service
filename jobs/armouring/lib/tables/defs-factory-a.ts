import { Prisma } from "../generated/prisma/client.ts";
import { isPlant } from "../plants.ts";
import type { TableDef } from "./defs.ts";

// Tables of the factory-a pages (09-Dec-26 conversion to the server-side table). Registered in TABLES (defs.ts) by one spread.
// SQL tables need no plant filter: /api/tables runs them on the plant's own schema (getTableEnv → sqlFor).
export const FACTORY_A_TABLES = {
  // /factory/bom: changes seen between two copies of the MC-stage BOM sheet.
  "factory-bom-changes": {
    name: "factory-bom-changes",
    title: "MC BOM changes",
    source: () => Prisma.sql`(
      SELECT id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "at", contract_no AS "contractNo", item_code AS "itemCode",
             field, old_value AS "oldValue", new_value AS "newValue"
      FROM mc_bom_changes) t`,
    columns: [
      { key: "at", label: "Seen", kind: "day" },
      { key: "contractNo", label: "Contract", kind: "text" },
      { key: "itemCode", label: "Item", kind: "text" },
      { key: "field", label: "What", kind: "text" },
      { key: "oldValue", label: "Was", kind: "text" },
      { key: "newValue", label: "Now", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"at" DESC`,
    defaultSort: { key: "at", dir: "desc" },
    tiebreak: Prisma.sql`"id" DESC`,
    defaultSize: 25,
  },
  // /factory/mc: open ERP MCs with no production order raised against them (lib/mail/mc.ts mcsWithoutProdOrder).
  "factory-mc-no-prod-order": {
    name: "factory-mc-no-prod-order",
    title: "MCs with no production order",
    source: () => Prisma.sql`(
      SELECT m.mc_no AS "mcNo", min(m.contract_no) AS "contractNo",
             string_agg(NULLIF(m.item_name, ''), '; ' ORDER BY m.slno) AS "items"
      FROM sales_mc_lines m
      WHERE NOT EXISTS (SELECT 1 FROM sales_prod_orders p WHERE p.mc_no = m.mc_no AND p.prod_order <> '')
      GROUP BY m.mc_no) t`,
    columns: [
      { key: "mcNo", label: "MC no.", kind: "text" },
      { key: "contractNo", label: "Contract", kind: "text" },
      { key: "items", label: "Items", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"mcNo" ASC`,
    defaultSort: { key: "mcNo", dir: "asc" },
    tiebreak: Prisma.sql`"mcNo" ASC`,
    defaultSize: 25,
  },
  // /factory/di: matched against the DI mails in TypeScript, so computed; read through a cached loader.
  "factory-di-not-requested": {
    name: "factory-di-not-requested",
    title: "Inspected, DI not requested",
    rows: async ({ machine }) => {
      const plant = machine.toLowerCase();
      if (!isPlant(plant)) return [];
      // Dynamic: lib/cached.ts pulls in next/cache, which the table tests must not load.
      const { cachedDiNotRequested } = await import("../cached.ts");
      return cachedDiNotRequested(plant);
    },
    columns: [
      { key: "inspectionNo", label: "Inspection", kind: "text" },
      { key: "date", label: "Inspected", kind: "day" },
      { key: "offerNo", label: "Offer", kind: "text" },
      { key: "mcNo", label: "MC no.", kind: "text" },
      { key: "contractNo", label: "Contract", kind: "text" },
      { key: "itemCode", label: "Item", kind: "text" },
      { key: "qty", label: "Qty awaiting DI", kind: "number", format: "plain" },
    ],
    defaultSort: { key: "date", dir: "asc" },
    defaultSize: 25,
  },
} satisfies Record<string, TableDef>;
