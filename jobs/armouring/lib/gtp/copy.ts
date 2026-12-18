// The exact copy of the Laser GTP Generation Dashboard's tables into this app's gtp_ tables (npm run gtp:copy,
// scripts/gtp-copy.ts; style of scripts/tender-copy.ts). The source tables have other names (and a pg_dump of them
// cannot load into renamed tables), so rows are read and written as text, column by column, in forms that do not
// depend on either server's settings: timestamps to the millisecond, bytea as hex, jsonb as Postgres prints it.
// Its Clerk "User" table is never copied. Nothing here connects to a database: the caller passes the two runners.

type Kind = "text" | "int" | "ts" | "jsonb" | "bytea";
export type CopyTable = { from: string; to: string; columns: Record<string, Kind>; batch: number };

/** Source table -> ours, in foreign-key order (gtp_docket first). Column names are the same on both sides (migration 20261214180000_gtp). */
export const GTP_COPY: CopyTable[] = [
  {
    from: "DocketRecord", to: "gtp_docket", batch: 500,
    columns: { id: "text", docketNumber: "text", utility: "text", partyName: "text", projectRefNo: "text", enquiryTenderNo: "text", createdAt: "ts", updatedAt: "ts",
      loiNo: "text", Project: "text", generationVersion: "int", titleBlockCustomRows: "jsonb", titleBlockMode: "text" },
  },
  { from: "Attachment", to: "gtp_attachment", batch: 500, columns: { id: "text", recordId: "text", name: "text", url: "text", type: "text", size: "int", createdAt: "ts", updatedAt: "ts" } },
  // Small batches: a row carries a whole PDF, or the page text of a tender.
  { from: "GtpMail", to: "gtp_mail", batch: 5, columns: { id: "text", recordId: "text", stage: "text", version: "int", sentTo: "text", cc: "text", byUser: "text", messageId: "text", fileName: "text", pdf: "bytea", createdAt: "ts" } },
  { from: "AutoGtpRun", to: "gtp_auto_run", batch: 5, columns: { id: "text", recordId: "text", status: "text", step: "text", message: "text", counts: "jsonb", result: "jsonb", pages: "jsonb", startedBy: "text", createdAt: "ts", finishedAt: "ts" } },
  { from: "SmartsheetGtp", to: "gtp_smartsheet_file", batch: 500, columns: { id: "text", docketNumber: "text", name: "text" } },
];

const q = (name: string) => `"${name}"`;
const TS = `'YYYY-MM-DD"T"HH24:MI:SS.MS'`;
/** A column as text, the same on any server. */
const asText = (col: string, kind: Kind) => (kind === "ts" ? `to_char(${q(col)}, ${TS})` : kind === "bytea" ? `encode(${q(col)}, 'hex')` : `${q(col)}::text`);
/** That text back as the column's type. */
const fromText = (col: string, kind: Kind) =>
  kind === "ts" ? `to_timestamp(r.${q(col)}, ${TS})::timestamp(3)` : kind === "bytea" ? `decode(r.${q(col)}, 'hex')` : kind === "int" ? `r.${q(col)}::int` : kind === "jsonb" ? `r.${q(col)}::jsonb` : `r.${q(col)}`;

const cols = (t: CopyTable) => Object.entries(t.columns);

/** One page of a table as text, by id ($1 = the last id of the page before, "" to start; $2 = page size). */
export const readSql = (t: CopyTable, table = t.from) =>
  `SELECT ${cols(t).map(([c, k]) => `${asText(c, k)} AS ${q(c)}`).join(", ")} FROM ${q(table)} WHERE "id" > $1 ORDER BY "id" LIMIT $2`;

/** Inserts one page ($1 = the rows as a JSON array of objects of text). */
export const writeSql = (t: CopyTable) =>
  `INSERT INTO ${q(t.to)} (${cols(t).map(([c]) => q(c)).join(", ")}) SELECT ${cols(t).map(([c, k]) => fromText(c, k)).join(", ")} FROM json_to_recordset($1::json) AS r(${cols(t).map(([c]) => `${q(c)} text`).join(", ")})`;

/** Row count and an order-free checksum of a table over its listed columns (so column order in the table does not matter). */
export const fingerprintSql = (t: CopyTable, table: string) =>
  `SELECT count(*)::text AS n, coalesce(sum(hashtextextended(ROW(${cols(t).map(([c, k]) => asText(c, k)).join(", ")})::text, 0)), 0)::text AS h FROM ${q(table)}`;

export const truncateSql = () => `TRUNCATE ${GTP_COPY.map((t) => q(t.to)).join(", ")}`;

/** Runs one statement and gives its rows. */
export type Run = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

/** Replaces our five tables with the source's rows. `dst` must be inside ONE transaction: a failure leaves nothing changed. */
export async function copyTables(src: Run, dst: Run, log: (line: string) => void = () => {}) {
  await dst(truncateSql());
  for (const t of GTP_COPY) {
    let last = "", n = 0;
    for (;;) {
      const rows = await src(readSql(t), [last, t.batch]);
      if (rows.length === 0) break;
      await dst(writeSql(t), [JSON.stringify(rows)]);
      n += rows.length;
      last = String(rows[rows.length - 1].id);
    }
    log(`${t.to}: ${n} rows`);
  }
}

export type TableCheck = { table: string; same: boolean; source: string; here: string };

/** Row count and checksum of every table on both sides. */
export async function checkTables(src: Run, dst: Run): Promise<TableCheck[]> {
  const out: TableCheck[] = [];
  for (const t of GTP_COPY) {
    const [[a], [b]] = await Promise.all([src(fingerprintSql(t, t.from)), dst(fingerprintSql(t, t.to))]);
    const source = `${a.n} ${a.h}`, here = `${b.n} ${b.h}`;
    out.push({ table: t.to, same: source === here, source, here });
  }
  return out;
}

/** The settings guard (as tender_copy_disabled): anything but null / false stops a copy; --check still runs. */
export const copyDisabled = (value: string | null | undefined) => !!value && value !== "false" && value !== "null";
