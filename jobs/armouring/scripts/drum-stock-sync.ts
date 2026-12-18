// npm run sync:drum-stock: ERP stock of drum material (flanges, battens, tie rods, plates) at Kharagpur and Poly Park
// from the SFG Data API STOCK_REPORT, for the Drum purchase board, and the drum production receipts and flange issues
// (STK_MOVEMENT_FY) for the production-entry check. LAN only; read only on ERP.
import { dbFor } from "../lib/db.ts";
import { syncDrumStock } from "../lib/drum-purchase/erp-stock.ts";
import { syncDrumProduction } from "../lib/drum-purchase/production.ts";
import { raiseAllAutoIndents } from "../lib/drum-purchase/auto.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
const base = process.env.SFG_DATA_API_URL;
if (!base) throw new Error("Set SFG_DATA_API_URL in .env (LAN only)");
const db = dbFor("kgp");
const api = base.replace(/\/?$/, "/");
console.log("stock", await syncDrumStock(db, api));
console.log("production", await syncDrumProduction(db, api));
console.log("system indents", await raiseAllAutoIndents());
await db.$disconnect();
