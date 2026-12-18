// Reads the SFG Data API (LAN, read-only): http://192.168.1.190:8090/<table>?limit&offset.

import { PLANTS, type PlantId } from "../plants.ts";

const PAGE = 50_000;
export const ERP_TABLE = "oracle_817039f9"; // Oracle: STK_MOVEMENT_FY
export const ITEM_TABLE = "oracle_86dca7b4"; // Oracle: PPT_ITEM_MAST
export const GRID_TABLE = "grid_production";

type Row = Record<string, string | null>;

function base() {
  const url = process.env.SFG_DATA_API_URL;
  if (!url) throw new Error("SFG_DATA_API_URL is not set");
  return url.endsWith("/") ? url : `${url}/`;
}

/** Every row of one table, page by page. */
export async function readTable(table: string): Promise<Row[]> {
  const out: Row[] = [];
  const key = process.env.SFG_DATA_API_KEY;
  for (let offset = 0; ; offset += PAGE) {
    const res = await fetch(`${base()}${table}?limit=${PAGE}&offset=${offset}`, {
      headers: key ? { "x-api-key": key } : undefined,
      signal: AbortSignal.timeout(180_000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error(`${table}: HTTP ${res.status}`);
    const page = (await res.json()) as Row[];
    if (!Array.isArray(page)) throw new Error(`${table}: not a list of rows`);
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

export const num = (v: string | null | undefined) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Grid is read only for a plant that allows it: never Kharagpur (standing MD rule), cross-check only elsewhere. */
export function readGrid(plant: PlantId): Promise<Row[]> {
  if (!PLANTS[plant].grid) throw new Error(`Grid is never read for ${PLANTS[plant].name}`);
  return readTable(GRID_TABLE);
}
