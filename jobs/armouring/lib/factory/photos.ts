// Phase 2: photo files in Vercel Blob, private (BLOB_READ_WRITE_TOKEN). Only signed-in users see them, through
// /api/factory/photo/<id>; the store's own URLs are never shown.
import { del, get, head } from "@vercel/blob";
import { PLANTS, type PlantId } from "../plants.ts";
import { isPoint, type Point } from "./points.ts";

export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
export const PHOTOS_PER_ENTRY = 8;

export const photoPrefix = (plant: PlantId, point: Point) => `factory/${plant}/${point}/`;

/** "factory/kgp/steel_bobbin/…" → its plant and point; anything else → null. */
export function parsePhotoPath(pathname: string): { plant: PlantId; point: Point } | null {
  const m = /^factory\/([a-z]+)\/([a-z_]+)\/[^/]+$/.exec(pathname);
  if (!m || !(m[1] in PLANTS) || !isPoint(m[2])) return null;
  return { plant: m[1] as PlantId, point: m[2] };
}

/** Size and type of a stored photo, or null when it is not in the store. */
export async function photoInfo(pathname: string) {
  try {
    const h = await head(pathname);
    return { size: h.size, contentType: h.contentType };
  } catch {
    return null;
  }
}

export async function photoBytes(pathname: string): Promise<{ data: Buffer; mimeType: string }> {
  const r = await get(pathname, { access: "private" });
  if (!r || r.statusCode !== 200) throw new Error("A photo could not be read from the store.");
  return { data: Buffer.from(await new Response(r.stream).arrayBuffer()), mimeType: r.blob.contentType };
}

export async function photoStream(pathname: string) {
  const r = await get(pathname, { access: "private" });
  return r && r.statusCode === 200 ? r : null;
}

export const removePhotoFiles = (pathnames: string[]) => (pathnames.length ? del(pathnames) : Promise.resolve());
