// Pulls ERP and Grid production into this app's own database. Kharagpur rows are dropped before they are stored.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { classifyGodown, KGP_PLANTS } from "./plant.ts";
import { ERP_TABLE, ITEM_TABLE, num, readGrid, readTable } from "./source.ts";

const asDate = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00Z`);

async function run(db: PrismaClient, source: "ERP" | "GRID", load: () => Promise<number>) {
  const r = await db.dgSyncRun.create({ data: { source } });
  try {
    const rows = await load();
    await db.dgSyncRun.update({ where: { id: r.id }, data: { ok: true, rows, finishedAt: new Date() } });
    return { source, ok: true, rows };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    await db.dgSyncRun.update({ where: { id: r.id }, data: { error, finishedAt: new Date() } });
    return { source, ok: false, error };
  }
}

async function loadErp(db: PrismaClient) {
  const [moves, items] = await Promise.all([readTable(ERP_TABLE), readTable(ITEM_TABLE)]);
  const item = new Map(items.map((i) => [i.IC, { um: i.UM, group: i.L3 }]));
  const data = moves
    .filter((r) => r.TNATURE === "PROD" && num(r.RECD) > 0 && r.TXN_DAY && r.GODOWN_CODE)
    .filter((r) => classifyGodown(r.GODOWN_CODE!, r.GODOWN_NAME ?? "").kind !== "kgp")
    .map((r) => ({
      day: asDate(r.TXN_DAY!),
      godownCode: r.GODOWN_CODE!,
      godownName: r.GODOWN_NAME ?? "",
      itemCode: r.ITEM_CODE ?? "",
      itemName: r.ITEM_NAME ?? "",
      itemNature: r.ITEM_NATURE,
      itemGroup: item.get(r.ITEM_CODE ?? "")?.group ?? null,
      um: item.get(r.ITEM_CODE ?? "")?.um ?? null,
      qty: num(r.RECD),
      txnCount: Math.round(num(r.TXN_COUNT)),
    }));
  if (!data.length) throw new Error("ERP returned no production rows; kept the last load");
  // Replace the snapshot in one go, so a failed load never leaves half the data.
  // One transaction, so a failed load leaves the old rows. 60 s: the default 5 s is too short for this many rows.
  await db.$transaction(
    async (tx) => {
      await tx.dgErpProd.deleteMany();
      await tx.dgErpProd.createMany({ data });
    },
    { timeout: 60_000 },
  );
  return data.length;
}

async function loadGrid(db: PrismaClient) {
  const rows = await readGrid("dhulagori");
  const data = rows
    .filter((r) => r.id && r.date && (r.production_machine_name || r.equipment_name))
    .filter((r) => !KGP_PLANTS.has(r.plant_code ?? "") && !/\bKGP\b|KHARAGPUR/i.test(r.plant_name ?? ""))
    .map((r) => ({
      id: r.id!,
      day: asDate(r.date!),
      plantCode: r.plant_code ?? "",
      plantName: r.plant_name,
      machineCode: r.production_machine_code,
      machineName: (r.production_machine_name || r.equipment_name)!,
      machineType: r.machine_type,
      itemCode: r.item_code,
      itemName: r.item_name,
      um: r.um,
      qtyM: num(r.production_qty_mtr),
    }));
  // One transaction, so a failed load leaves the old rows. 60 s: the default 5 s is too short for this many rows.
  await db.$transaction(
    async (tx) => {
      await tx.dgGridProd.deleteMany();
      await tx.dgGridProd.createMany({ data });
    },
    { timeout: 60_000 },
  );
  return data.length;
}

export async function syncAll(db: PrismaClient) {
  return Promise.all([run(db, "ERP", () => loadErp(db)), run(db, "GRID", () => loadGrid(db))]);
}
