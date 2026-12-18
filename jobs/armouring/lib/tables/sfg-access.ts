import { auth } from "@/auth";
import type { QueryEnv } from "./query";
import { SFG_PREFIX, SFG_ROLES, sfgDef } from "./sfg";

/** May this reader see the SFG tables? The dashboard is public; these are not. */
export const canSeeSfg = async () => SFG_ROLES.includes((await auth())?.user?.role ?? "");

/** For /api/tables: an SFG table's definition for a reader who may see it; null for anyone else, so it reads as an unknown table. */
export const sfgFor = (env: () => Promise<QueryEnv>) => async (table: string) =>
  table.startsWith(SFG_PREFIX) && (await canSeeSfg()) ? sfgDef(table, (await env()).client) : null;
