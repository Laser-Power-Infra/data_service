// armouring's smartsheet-attachments job (app/api/jobs/smartsheet-attachments/route.ts) run outside the web app.
//   node entries/smartsheet-attachments.ts [--dry]     --dry reads Smartsheet and writes nothing
import { db } from "../lib/db.ts";
import { syncSmartsheetAttachments } from "../lib/tender/smartsheet-attachments.ts";
import { prismaDb } from "../lib/tender/sql.ts";

const r = await syncSmartsheetAttachments(prismaDb(db), { dryRun: process.argv.includes("--dry") });
const success = r.sheets > 0;
console.log(JSON.stringify({ success, ...r }, null, 2));
await db.$disconnect();
process.exit(success ? 0 : 1);
