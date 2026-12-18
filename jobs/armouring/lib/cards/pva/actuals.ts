// Actual production per machine · order · stage · shift for Plan vs Actual. Source: the SFG dashboard production entry
// (MD 12-Dec-26) – never Grid. The SFG Data API has no production-entry-per-shift table yet (only grid_production, which
// is Grid and so not allowed), so no source is connected: this returns null and every Actual, Diff, % and code prints
// blank until it is. When the table is given, read it here (server-side, read only) and return its rows.
import type { PlantId } from "../../plants.ts";
import type { ActualLine } from "./logic.ts";

export type Actuals = { rows: ActualLine[]; /** When the source was read, "dd-Mon-yy HH:mm"; null = blank. */ at: string | null };

/** Not connected (see above). `day` is yyyy-mm-dd. */
export async function loadActuals(plant: PlantId, day: string): Promise<Actuals | null> {
  void plant;
  void day;
  return null;
}

/** What the screen and the card print for the actual source while it is not connected. */
export const ACTUAL_SOURCE = "SFG dashboard production entry – never Grid";
