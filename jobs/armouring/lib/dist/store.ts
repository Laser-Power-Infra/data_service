// Distribution Projects in the database: storing an extract (lib/dist/import.ts) and the sync log. SQL through the two
// calls every client has ($queryRaw / $executeRaw), so the same code runs on Neon and on PGlite in the tests.
import { Prisma } from "../generated/prisma/client.ts";
import { checkContact, isStage, type ContactForm } from "./followup.ts";
import { normalise, SPECS, type Col, type Extract, type Spec, type Value } from "./import.ts";

export type DistDb = { $queryRaw<T = unknown>(q: Prisma.Sql): Promise<T>; $executeRaw(q: Prisma.Sql): Promise<number> };

const id = (s: string) => Prisma.raw(`"${s}"`); // identifiers come only from SPECS
const CAST: Record<Col["kind"], string> = { text: "text", num: "float8", money: "numeric", day: "date", bool: "boolean" };
const cell = (col: Col, v: Value) => Prisma.sql`${v}::${Prisma.raw(CAST[col.kind])}`;

/** Insert or update by key, source columns only: the website's own columns of the row stay as they are. */
async function upsert(db: DistDb, s: Spec, rows: Record<string, Value>[]) {
  const cols = Prisma.join(s.cols.map((c) => id(c.col)));
  const set = Prisma.join(s.cols.slice(1).map((c) => Prisma.sql`${id(c.col)} = EXCLUDED.${id(c.col)}`));
  const size = Math.floor(20_000 / s.cols.length); // bound values per statement
  for (let i = 0; i < rows.length; i += size) {
    const values = Prisma.join(rows.slice(i, i + size).map((r) => Prisma.sql`(${Prisma.join(s.cols.map((c) => cell(c, r[c.col])))})`));
    await db.$executeRaw(Prisma.sql`INSERT INTO ${id(s.table)} (${cols}) VALUES ${values} ON CONFLICT (${id(s.key)}) DO UPDATE SET ${set}`);
  }
}

export type TableResult = { table: string; ok: boolean; rows: number; note: string | null };

/**
 * Stores an extract table by table and logs each in dist_sync_run. A table that fails keeps its last good rows and the
 * others go on. Bills of a project the website does not have are left out and listed (never a bill without its project).
 * shortcut: a table is not stored in one transaction, so a failure part-way leaves the rows already upserted (true
 * source rows) and skips the removal; wrap in a transaction if a half-stored table ever misleads.
 */
export async function importExtract(db: DistDb, extract: Extract): Promise<TableResult[]> {
  const source = String(extract.source ?? "").trim() || "unknown";
  const results: TableResult[] = [];
  for (const s of SPECS) {
    if (!Object.hasOwn(extract.tables ?? {}, s.table)) continue;
    let res: TableResult;
    try {
      const { rows, skipped } = normalise(s, extract.tables[s.table]);
      let keep = rows;
      if (s.table === "dist_bill") {
        const have = new Set((await db.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM dist_project`)).map((p) => p.id));
        keep = rows.filter((r) => have.has(String(r.project_id)) || void skipped.push(`${r.bill_no}: project ${r.project_id} is not in dist_project`));
      }
      await upsert(db, s, keep);
      if (s.prune && !extract.partial) await db.$executeRaw(Prisma.sql`DELETE FROM ${id(s.table)} WHERE ${id(s.key)} <> ALL(${keep.map((r) => String(r[s.key]))}::text[])`);
      res = { table: s.table, ok: true, rows: keep.length, note: skipped.length ? `${skipped.length} left out: ${skipped.slice(0, 20).join("; ")}${skipped.length > 20 ? "; …" : ""}` : null };
    } catch (e) {
      res = { table: s.table, ok: false, rows: 0, note: (e as Error).message.slice(0, 500) };
    }
    await db.$executeRaw(Prisma.sql`INSERT INTO dist_sync_run (source, tbl, rows, ok, note) VALUES (${source}, ${res.table}, ${res.rows}, ${res.ok}, ${res.note})`);
    results.push(res);
  }
  return results;
}

/** Guide section 7: data older than this is shown with a warning, as Club & Run. */
export const STALE_HOURS = 18;
export type Freshness = { table: string; at: Date | null };

/** The last good import of each of these source tables; `at: null` = never loaded (not connected). */
export async function freshness(db: DistDb, tables: readonly string[]): Promise<Freshness[]> {
  const rows = await db.$queryRaw<{ tbl: string; at: Date }[]>(Prisma.sql`SELECT tbl, max(at) AS at FROM dist_sync_run WHERE ok AND tbl = ANY(${[...tables]}::text[]) GROUP BY tbl`);
  return tables.map((t) => ({ table: t, at: rows.find((r) => r.tbl === t)?.at ?? null }));
}

// ── Follow-up writes (phase P1). Each is one statement, so the bill, its log and dist_change move together. ──

const none = (s: string | null | undefined) => (s && s.trim() ? s.trim() : null);

/**
 * Logs a contact on a bill and, with it, moves the stage and sets the next date (DP-A-07: no stage move without a log
 * entry; DP-A-06 is checked by checkContact). Every changed value goes to dist_change with old and new. Null = done.
 */
export async function logContact(db: DistDb, o: { billNo: string; userId: string; who: string; md: boolean; f: ContactForm }): Promise<string | null> {
  const [bill] = await db.$queryRaw<{ stage: string; next: string | null }[]>(Prisma.sql`SELECT followup_stage AS stage, to_char(next_action_date, 'YYYY-MM-DD') AS next FROM dist_bill WHERE bill_no = ${o.billNo}`);
  if (!bill || !isStage(bill.stage)) return "No such bill.";
  const why = checkContact(o.f, bill.stage, o.md);
  if (why) return why;
  const next = none(o.f.nextDate);
  const note = o.f.note.trim();
  const done = await db.$executeRaw(Prisma.sql`
    WITH u AS (UPDATE dist_bill SET followup_stage = ${o.f.stageTo}, next_action_date = ${next}::date, last_contact_at = now()
               WHERE bill_no = ${o.billNo} AND followup_stage = ${bill.stage} RETURNING bill_no),
         l AS (INSERT INTO dist_followup_log (bill_no, by_user_id, contact_person, mode, note, stage_from, stage_to, next_action, next_date)
               SELECT bill_no, ${o.userId}::text, ${none(o.f.contactPerson)}::text, ${o.f.mode}::text, ${note}::text, ${bill.stage}::text, ${o.f.stageTo}::text, ${none(o.f.nextAction)}::text, ${next}::date FROM u)
    INSERT INTO dist_change ("by", tbl, key, field, old_value, new_value)
    SELECT ${o.who}::text, 'dist_bill', u.bill_no, x.field, x.old, x.new
    FROM u, (VALUES ('followup_log', NULL, ${note}::text), ('followup_stage', ${bill.stage}::text, ${o.f.stageTo}::text), ('next_action_date', ${bill.next}::text, ${next}::text)) x(field, old, new)
    WHERE x.old IS DISTINCT FROM x.new`);
  return done ? null : "This bill was changed by someone else just now. Reload and try again.";
}

/** Sets or clears a bill's follow-up owner; logged with the old and the new owner. Null = done. */
export async function setOwner(db: DistDb, o: { billNo: string; ownerUserId: string | null; who: string }): Promise<string | null> {
  const [found] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    WITH old AS (SELECT bill_no, owner_user_id FROM dist_bill WHERE bill_no = ${o.billNo}),
         u AS (UPDATE dist_bill b SET owner_user_id = ${o.ownerUserId} FROM old WHERE b.bill_no = old.bill_no RETURNING b.bill_no),
         c AS (INSERT INTO dist_change ("by", tbl, key, field, old_value, new_value)
               SELECT ${o.who}::text, 'dist_bill', old.bill_no, 'owner_user_id', old.owner_user_id, ${o.ownerUserId}::text FROM old, u WHERE old.owner_user_id IS DISTINCT FROM ${o.ownerUserId}::text)
    SELECT count(*)::int AS n FROM old`);
  return found.n ? null : "No such bill.";
}

/** Sets or clears a project's HOD (a website user: he may follow up the project's bills and gets its flags); logged with old and new. Null = done. */
export async function setHod(db: DistDb, o: { projectId: string; hodUserId: string | null; who: string }): Promise<string | null> {
  const [found] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    WITH old AS (SELECT id, hod_user_id FROM dist_project WHERE id = ${o.projectId}),
         u AS (UPDATE dist_project p SET hod_user_id = ${o.hodUserId} FROM old WHERE p.id = old.id RETURNING p.id),
         c AS (INSERT INTO dist_change ("by", tbl, key, field, old_value, new_value)
               SELECT ${o.who}::text, 'dist_project', old.id, 'hod_user_id', old.hod_user_id, ${o.hodUserId}::text FROM old, u WHERE old.hod_user_id IS DISTINCT FROM ${o.hodUserId}::text)
    SELECT count(*)::int AS n FROM old`);
  return found.n ? null : "No such project.";
}

/** Gives every open bill of a project that has no owner to one owner (the first step to "no bill without an owner"). Returns how many. */
export async function assignProject(db: DistDb, o: { projectId: string; ownerUserId: string; who: string }): Promise<number> {
  return db.$executeRaw(Prisma.sql`
    WITH u AS (UPDATE dist_bill SET owner_user_id = ${o.ownerUserId} WHERE project_id = ${o.projectId} AND balance > 0 AND owner_user_id IS NULL RETURNING bill_no)
    INSERT INTO dist_change ("by", tbl, key, field, old_value, new_value) SELECT ${o.who}::text, 'dist_bill', bill_no, 'owner_user_id', NULL, ${o.ownerUserId}::text FROM u`);
}
