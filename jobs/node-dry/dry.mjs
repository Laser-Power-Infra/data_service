// The dry run itself (see register.mjs): Prisma writes and console lines go to the report, in the database's own
// table and column names, one JSON line each. The format is read by src/compare.rs.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { schemaMap } from "./schema-map.mjs";

const lines = [JSON.stringify({ op: "start", at: new Date().toISOString() })];
let ids = 0;
const dryId = () => `dry-${++ids}`;
const isDryId = (v) => typeof v === "string" && v.startsWith("dry-");

/** A value as JSON can carry it: dates as ISO text, big integers and decimals as numbers, bytes as their length. */
function plain(v) {
  if (v === null || v === undefined) return v;
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : String(v);
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "Invalid Date" : v.toISOString();
  if (v instanceof Error) return v.message;
  if (v instanceof Uint8Array) return { $bytes: v.length };
  if (v instanceof Map) return [...v].map(plain);
  if (v instanceof Set) return [...v].map(plain);
  if (Array.isArray(v)) return v.map((x) => (x === undefined ? null : plain(x)));
  if (typeof v === "object") {
    if (typeof v.toFixed === "function" && typeof v.toNumber === "function") return v.toNumber(); // Prisma.Decimal
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && typeof x !== "function").map(([k, x]) => [k, plain(x)]));
  }
  return typeof v === "function" || typeof v === "symbol" ? undefined : v;
}
const record = (line) => lines.push(JSON.stringify(plain(line)));

// What the script prints is part of its output. console.table prints through console.log: only the outer call counts.
// Node's own warnings ("(node:1) Warning: ...") are not the script's.
let printing = false;
for (const level of ["log", "info", "warn", "error", "table", "debug"]) {
  const real = console[level].bind(console);
  console[level] = (...args) => {
    const outer = !printing;
    if (outer && !/^\(node:\d+\) /.test(String(args[0]))) record({ op: "log", args });
    printing = true;
    try {
      real(...args);
    } finally {
      if (outer) printing = false;
    }
  };
}
// A dry run changes nothing outside this service either. The one call a sync job makes that does: it tells the SFG Data API
// to pull fresh data (POST .../api/scheduler/sfg-sync, lib/cards/clone.ts). It is answered "ok" here and never sent; the
// Rust rewrites skip it the same way. Every other request goes out, because reads (and the Google sign-in) need to.
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = String(input?.url ?? input);
  if (init?.method === "POST" && /\/api\/scheduler\/sfg-sync$/.test(url.split("?")[0])) return Promise.resolve(new Response("{}", { status: 200 }));
  return realFetch(input, init);
};

process.on("exit", (code) => {
  lines.push(JSON.stringify({ op: "end", at: new Date().toISOString(), exit: code }));
  if (process.env.DRY_PLAN) writeFileSync(process.env.DRY_PLAN, lines.join("\n") + "\n");
});

let models;
const model = (name) => (models ??= schemaMap(readFileSync("prisma/schema.prisma", "utf8")))[name];

/** Prisma's field names -> the database's column names, one level deep. A compound key ({ plant_no: { plant, no } }) is opened up. */
function columns(m, obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    if (m.fields[k]) out[m.fields[k]] = v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && "equals" in v && Object.keys(v).length === 1 ? v.equals : v;
    else if (!m.relations.includes(k) && v && typeof v === "object" && !Array.isArray(v) && !["AND", "OR", "NOT"].includes(k)) Object.assign(out, columns(m, v));
    else out[k] = v; // a relation or AND/OR/NOT: left in Prisma's words
  }
  return out;
}

/**
 * Statements that change something. `SET LOCAL` (the search path inside a transaction) is let through.
 * `select setval(...)` moves a sequence, which a rollback does not undo. An UPDATE may carry an alias (`update "T" t set`).
 */
const writes = (sql) => /^\s*(insert|update|delete|truncate|create|alter|drop|merge|call|do|refresh|grant|revoke|comment|copy)\b/i.test(sql) || /^\s*select\s+setval\b/i.test(sql) || (/^\s*with\b/i.test(sql) && /\b(insert\s+into|update\s+\S+(\s+(as\s+)?\w+)?\s+set|delete\s+from)\b/i.test(sql));

/** `WITH ins AS (INSERT ... RETURNING 1) SELECT count(*)::int AS n FROM ins`: the caller reads `rows[0].n` of the answer. Nothing was written, so 0. */
const countsRows = (sql) => /select\s+count\(\*\)(::int)?\s+as\s+n\s+from\s+\w+\s*$/i.test(sql);

const WRITE_OPS = new Set(["create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany"]);

function extension(base, schema) {
  const delegate = (name) => base[name[0].toLowerCase() + name.slice(1)];
  return {
    query: {
      async $allOperations({ model: name, operation, args, query }) {
        if (!name) {
          if (!/^\$(query|execute)Raw/.test(operation)) return query(args);
          // $queryRaw`...` gives a Prisma.Sql object; the Unsafe forms give [text, ...params]
          const sql = Array.isArray(args) ? String(args[0]) : (args?.text ?? args?.sql ?? args?.strings?.join("?") ?? "");
          const params = Array.isArray(args) ? args.slice(1) : (args?.values ?? []);
          if (!writes(sql)) return query(args);
          record({ op: "sql", sql: sql.split(/\s+/).filter(Boolean).join(" "), params });
          return operation.startsWith("$execute") ? 0 : countsRows(sql) ? [{ n: 0 }] : [];
        }
        if (!WRITE_OPS.has(operation)) return query(args);
        const m = model(name);
        const table = schema ? `${schema}.${m.table}` : m.table;
        const where = columns(m, args?.where ?? {});
        const hasDryKey = Object.values(where).some(isDryId);
        const withIds = (row) => ({ ...row, ...Object.fromEntries(Object.keys(m.gen).filter((f) => row?.[f] === undefined).map((f) => [f, dryId()])) });
        const count = async () => ({ count: hasDryKey ? 0 : await delegate(name).count({ where: args?.where }) });
        switch (operation) {
          case "create":
            record({ op: "create", table, data: columns(m, args.data) });
            return withIds(args.data);
          case "createMany":
          case "createManyAndReturn": {
            const rows = [args.data].flat();
            for (const r of rows) record({ op: "create", table, data: columns(m, r), ...(args.skipDuplicates ? { skipDuplicates: true } : {}) });
            return operation === "createMany" ? { count: rows.length } : rows.map(withIds);
          }
          case "update":
            record({ op: "update", table, where, data: columns(m, args.data) });
            return { ...Object.fromEntries(Object.entries(args.where ?? {}).filter(([, v]) => v === null || typeof v !== "object")), ...args.data };
          case "updateMany":
          case "updateManyAndReturn":
            record({ op: "update", table, where, data: columns(m, args.data) });
            return operation === "updateMany" ? count() : [];
          case "upsert": {
            record({ op: "upsert", table, where, create: columns(m, args.create), update: columns(m, args.update) });
            const found = hasDryKey ? null : await delegate(name).findFirst({ where: args.where });
            return found ? { ...found, ...args.update } : withIds(args.create);
          }
          case "delete":
            record({ op: "delete", table, where });
            return { ...args.where };
          default: // deleteMany
            record({ op: "delete", table, where });
            return count();
        }
      },
    },
  };
}

/** The PrismaClient class the script gets: making one gives the real client with every write caught. */
export function wrapClient(Real) {
  const made = new WeakSet(); // so `x instanceof PrismaClient` still holds for what we hand out (lib/db.ts reuses a client by that test)
  return new Proxy(Real, {
    construct(target, args) {
      const base = new target(...args);
      const client = base.$extends(extension(base, args[0]?.adapter?.drySchema));
      made.add(client);
      return client;
    },
    get: (target, key, receiver) => (key === Symbol.hasInstance ? (x) => made.has(x) || x instanceof target : Reflect.get(target, key, receiver)),
  });
}

/** The adapter class the script gets: it remembers the plant's Postgres schema, which the report puts before the table. */
export function wrapAdapter(Real, name) {
  return new Proxy(Real, {
    construct(target, args) {
      // DRY_TEST_PG=1: for testing against a plain Postgres, which Neon's driver cannot talk to (tests/ only).
      const Use = process.env.DRY_TEST_PG === "1" && name === "PrismaNeon" ? createRequire(`${process.cwd()}/dry-test-pg.cjs`)("@prisma/adapter-pg").PrismaPg : target;
      const adapter = new Use(...args);
      adapter.drySchema = args[1]?.schema;
      return adapter;
    },
  });
}
