// "Data source connected nahi hai" (Puja, 10-Dec-26): where a page's source is not connected, it says so instead of
// showing 0. A 0 is shown only when the source is connected and the value really is zero.
import type { FlowSource, SyncStatus } from "./flow/types.ts";
import { FLOW_SOURCES } from "./flow/types.ts";
import { PLANTS, type PlantId } from "./plants.ts";

export const notConnectedText = (what: string) => `Data source connected nahi hai (${what})`;

/** Factory pages fed by the ERP / SFG order chain. Material in, Steel to bobbin, Cut-section and Drawings are entered in the app. */
export const ORDER_CHAIN_PAGES: readonly string[] = ["", "/items", "/mc", "/bom", "/cost", "/offers", "/di", "/orders", "/mails"];
export const ORDER_CHAIN_SOURCE = "ERP / SFG order chain";

/** The plant's message for a source it does not have connected, or null when it is connected. */
export function plantNotConnected(plant: PlantId, what: string): string | null {
  return PLANTS[plant].sources ? null : notConnectedText(`${PLANTS[plant].name} – ${what}`);
}

/** A Business Flow source never synced well: not connected (a source that synced once and then failed is stale, not unconnected). */
export function flowNotConnected(source: FlowSource, statuses: SyncStatus[]): string | null {
  const s = statuses.find((x) => x.source === source);
  return s?.finishedAt ? null : notConnectedText(FLOW_SOURCES[source]);
}
