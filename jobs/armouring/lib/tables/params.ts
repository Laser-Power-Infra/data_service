import { z } from "zod";
import { FILTER_KINDS, RANGE_KINDS, TEXT_KINDS, type ColumnKind, type TableDef } from "./defs.ts";
import { BLANK, PAGE_SIZES } from "./shared.ts";

export { BLANK, PAGE_SIZES };

export type TableParams = {
  machine: string;
  /** The scope key (`key` param, "" when none): one order / item / lot. Bound as a value, never an identifier. */
  key: string;
  page: number;
  size: number;
  /** null = the table's own default order */
  sort: string | null;
  dir: "asc" | "desc";
  /** column key -> chosen values; "" means rows with no value */
  filters: Record<string, string[]>;
  /** column key -> text the column must contain (t.<key>) */
  text: Record<string, string>;
  /** column key -> inclusive bounds (ge.<key>, le.<key>): numbers for number columns, YYYY-MM-DD for day columns */
  range: Record<string, { ge?: string; le?: string }>;
};

/** Text typed by the reader. Postgres refuses a NUL byte, so it is a bad request, not a server error. */
export const requestText = z
  .string()
  .max(200)
  .refine((s) => !s.includes("\u0000"));

const BOUND: Partial<Record<ColumnKind, RegExp>> = { number: /^-?\d{1,15}(\.\d{1,6})?$/, day: /^\d{4}-\d{2}-\d{2}$/ };

export const defaultParams = (def: TableDef, machine: string, key = ""): TableParams => ({
  machine,
  key,
  page: 1,
  size: def.defaultSize,
  sort: null,
  dir: "desc",
  filters: {},
  text: {},
  range: {},
});

const bad = (message: string, name: string) => new z.ZodError([{ code: "custom", message, path: [name], input: name }]);

/** Request params for one table. Throws a ZodError on anything outside the table's whitelist. */
export function parseTableParams(def: TableDef, sp: URLSearchParams): TableParams {
  const keys = def.columns.map((c) => c.key);
  const scalar = z
    .object({
      machine: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/),
      key: requestText.default(""),
      page: z.coerce.number().int().min(1).max(100_000).default(1),
      size: z.coerce
        .number()
        .refine((n) => (PAGE_SIZES as readonly number[]).includes(n))
        .default(def.defaultSize),
      sort: z
        .string()
        .refine((s) => keys.includes(s))
        .nullable()
        .default(null),
      dir: z.enum(["asc", "desc"]).default("desc"),
    })
    .parse(Object.fromEntries(["machine", "key", "page", "size", "sort", "dir"].flatMap((k) => (sp.has(k) ? [[k, sp.get(k)]] : []))));

  const filters: TableParams["filters"] = {};
  const text: TableParams["text"] = {};
  const range: TableParams["range"] = {};
  for (const name of new Set(sp.keys())) {
    const dot = name.indexOf(".");
    const prefix = name.slice(0, dot);
    if (!["f", "t", "ge", "le"].includes(prefix)) continue;
    const column = def.columns.find((c) => c.key === name.slice(dot + 1));
    if (prefix === "f") {
      const values = z.array(requestText).max(200).parse(sp.getAll(name));
      if (!column || !FILTER_KINDS.includes(column.kind)) throw bad("Not a filter column", name);
      if (column.kind === "bool" && values.some((v) => v !== "true" && v !== "false" && v !== BLANK)) throw bad("Yes/no filter", name);
      filters[column.key] = values;
    } else if (prefix === "t") {
      if (!column || !TEXT_KINDS.includes(column.kind)) throw bad("Not a text column", name);
      const value = requestText.transform((s) => s.trim()).parse(sp.get(name));
      if (value) text[column.key] = value;
    } else {
      if (!column || !RANGE_KINDS.includes(column.kind)) throw bad("Not a range column", name);
      const value = sp.get(name) ?? "";
      if (!value) continue;
      if (!BOUND[column.kind]!.test(value)) throw bad("Bad bound", name);
      range[column.key] = { ...range[column.key], [prefix]: value };
    }
  }
  return { ...scalar, machine: scalar.machine.toUpperCase(), filters, text, range };
}
