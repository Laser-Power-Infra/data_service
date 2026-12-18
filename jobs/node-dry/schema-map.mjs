// Reads a Prisma schema for the two things a dry run and a Rust rewrite need from it:
//   - the database's own name of every table and column (Prisma code says dgErpProd.godownCode, the database dg_erp_prod.godown_code)
//   - the columns Prisma fills by itself: a cuid/uuid/autoincrement id, and @updatedAt
//
//   node jobs/node-dry/schema-map.mjs <schema.prisma> > schema-map.json     the per-table list the Rust jobs build in
import { readFileSync } from "node:fs";

const SCALARS = new Set(["String", "Int", "BigInt", "Float", "Decimal", "Boolean", "DateTime", "Json", "Bytes"]);

/** model name -> { table, fields: { field: column }, relations: [field], gen: { field: kind }, updatedAt: [field] } */
export function schemaMap(text) {
  const enums = new Set([...text.matchAll(/^enum\s+(\w+)\s*\{/gm)].map((m) => m[1]));
  const models = {};
  for (const m of text.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const model = { table: m[1], fields: {}, relations: [], gen: {}, updatedAt: [] };
    for (const raw of m[2].split("\n")) {
      const line = raw.replace(/\/\/.*$/, "").trim();
      const table = /^@@map\("([^"]+)"\)/.exec(line);
      if (table) model.table = table[1];
      const f = /^(\w+)\s+(\w+)(\[\]|\?)?(\s|$)/.exec(line);
      if (!f || line.startsWith("@@")) continue;
      const [, name, type] = f;
      if (!SCALARS.has(type) && !enums.has(type)) {
        model.relations.push(name);
        continue;
      }
      model.fields[name] = /@map\("([^"]+)"\)/.exec(line)?.[1] ?? name;
      const made = /@default\((cuid|uuid|autoincrement)\(/.exec(line)?.[1];
      if (made) model.gen[name] = made;
      if (/@updatedAt\b/.test(line)) model.updatedAt.push(name);
    }
    models[m[1]] = model;
  }
  return models;
}

/** table -> { gen: { column: kind }, updatedAt: [column] }, only for tables that have either. */
export function byTable(models) {
  const out = {};
  for (const m of Object.values(models)) {
    const gen = Object.fromEntries(Object.entries(m.gen).map(([f, k]) => [m.fields[f], k]));
    const updatedAt = m.updatedAt.map((f) => m.fields[f]);
    if (Object.keys(gen).length || updatedAt.length) out[m.table] = { gen, updatedAt };
  }
  return out;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop()) && process.argv[2]) {
  process.stdout.write(JSON.stringify(byTable(schemaMap(readFileSync(process.argv[2], "utf8"))), null, 1) + "\n");
}
