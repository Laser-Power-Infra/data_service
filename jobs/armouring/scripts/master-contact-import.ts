// npm run import:contacts [-- --dry]
// Copies the LASER, GMD - Water and OTHER PARTIES tabs of the party contact sheet into master_contact (lib/master/contacts.ts).
// --dry only counts. The sheet is read with the GMD website's Google login (credentials.json and token.json in the
// gmd-dashboard-website folder beside this one), so run it on a computer that has that folder; it needs DATABASE_URL.
import { readFileSync } from "node:fs";
import { google } from "googleapis";
import { dbFor } from "../lib/db.ts";
import { ready } from "../lib/marketing/read.ts";
import { compareContacts, CONTACT_SHEET, CONTACT_TABS, parseContacts, saveContacts } from "../lib/master/contacts.ts";
import { prismaDb } from "../lib/tender/sql.ts";

for (const f of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(f);
  } catch {}
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is not set in .env");
  process.exit(1);
}
const dry = process.argv.includes("--dry");

const login = (file: string) => JSON.parse(readFileSync(new URL(`../../gmd-dashboard-website/${file}`, import.meta.url), "utf8"));
const app = login("credentials.json").installed;
const auth = new google.auth.OAuth2(app.client_id, app.client_secret);
auth.setCredentials({ refresh_token: login("token.json").refresh_token });

const res = await google.sheets({ version: "v4", auth }).spreadsheets.values.batchGet({ spreadsheetId: CONTACT_SHEET, ranges: CONTACT_TABS.map((t) => `'${t.tab}'`) });
const { rows, skipped } = parseContacts((res.data.valueRanges ?? []).map((v) => v.values ?? []));
console.log("In the sheet:", CONTACT_TABS.map((t) => `${t.tab} ${rows.filter((r) => r.relation === t.relation).length}`).join(", "), `(${rows.length} in all)`);
if (skipped.length) {
  console.log(`Skipped: ${skipped.length}`);
  console.table(skipped);
}

const client = dbFor("kgp"); // company level: master_contact is in the main schema
try {
  const db = prismaDb(client);
  if (!(await ready(db, "master_contact"))) {
    console.log("master_contact is not in the database yet: apply migration 20261216160000_master_contact (npx prisma migrate deploy).");
    if (!dry) process.exitCode = 1;
  } else {
    const counts = await compareContacts(db, rows);
    if (!dry) await saveContacts(db, rows);
    console.log(dry ? "Would do:" : "Done:", counts);
  }
} finally {
  await client.$disconnect();
}
