// Which plant a request is for (server only).
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { dbFor } from "@/lib/db";
import { isPlant, PLANTS, type PlantId } from "@/lib/plants";

/** Pages and route handlers under app/[plant]: the plant of the route, or 404. */
export async function plantOf(params: Promise<{ plant: string }>): Promise<PlantId> {
  const { plant } = await params;
  if (!isPlant(plant)) notFound();
  return plant;
}

/** Pages of a plant's extra tabs (lib/plants.ts): 404 for a plant without that tab. */
export async function plantWithTab(params: Promise<{ plant: string }>, path: string): Promise<PlantId> {
  const id = await plantOf(params);
  if (!PLANTS[id].extraTabs.some((t) => t.path === path)) notFound();
  return id;
}

/**
 * Server actions: the plant of the page the action was called from (its URL's first segment).
 * shortcut: read from the Referer, which the browser sets on the action's own POST; a missing or foreign one is refused.
 * Pass the plant as an argument instead if actions are ever called from outside a plant page.
 */
export async function actionPlant(): Promise<PlantId> {
  const h = await headers();
  const ref = h.get("referer");
  const seg = ref && new URL(ref).host === h.get("host") ? new URL(ref).pathname.split("/")[1] : "";
  if (!isPlant(seg)) throw new Error("This action must be used from a plant page");
  return seg;
}

/** Server actions: the database of the plant the action was called from. */
export const actionDb = async () => dbFor(await actionPlant());
