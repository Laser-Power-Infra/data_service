// Who sees which parts of the Production Cards folder (MD 12-Dec-26 "individual login access"): each person signs in with
// his / her own email ID and sees only the parts listed for that email in card_access (view + PDF download). A person
// not in the list sees nothing. The admin and directors (view.all) see every part. Pure, except the two db helpers.
import type { PrismaClient } from "../../generated/prisma/client.ts";
import { can } from "../../access/roles.ts";
import { PART_KEYS } from "./defaults.ts";

export type Viewer = { email?: string | null; role?: string | null } | null | undefined;
export type AccessRow = { email: string; parts: string[]; pvaMachines?: string[] };

/** The part keys this person may open; empty = none. */
export function partsFor(user: Viewer, row: AccessRow | null): Set<string> {
  if (can(user, "view.all")) return new Set(PART_KEYS);
  if (!user?.email || !row || row.email !== user.email.toLowerCase()) return new Set();
  return new Set(row.parts.includes("*") ? PART_KEYS : row.parts.filter((p) => PART_KEYS.includes(p)));
}

/** Plan vs Actual: the machines this person enters reasons for. The admin, directors and the MD: all ("*"); a section
 *  head: "*" on the list; a shift supervisor: his / her machines (names or name prefixes); others none. */
export function pvaMachinesFor(user: Viewer, row: AccessRow | null): string[] {
  if (can(user, "view.all") || can(user, "approve")) return ["*"];
  if (!user?.email || !row || row.email !== user.email.toLowerCase()) return [];
  return row.pvaMachines ?? [];
}
/** Section head or MD: sees every machine, the "Pending reasons" filter, and may reopen entry. */
export const isPvaHead = (machines: string[]) => machines.includes("*");

/** A typed machine list cleaned: trimmed, no blanks or repeats; "*" alone when given. */
export function cleanMachines(list: string[]): string[] {
  const xs = [...new Set(list.map((x) => x.trim()).filter(Boolean))];
  return xs.includes("*") ? ["*"] : xs;
}

/** May change the list: the admin, and the MD (approve). */
export const canEditAccess = (user: Viewer) => can(user, "approve") || can(user, "edit.users");

/** The stored parts of a list, cleaned: known keys only, in folder order; "*" alone when every part is given. */
export function cleanParts(parts: string[]): string[] {
  if (parts.includes("*")) return ["*"];
  const set = new Set(parts);
  const keys = PART_KEYS.filter((k) => set.has(k));
  return keys.length === PART_KEYS.length ? ["*"] : keys;
}

type Db = Pick<PrismaClient, "cardAccess" | "cardAccessLog" | "$transaction">;

export async function accessRow(db: Pick<PrismaClient, "cardAccess">, email: string | null | undefined): Promise<AccessRow | null> {
  if (!email) return null;
  return db.cardAccess.findUnique({ where: { email: email.toLowerCase() }, select: { email: true, parts: true, pvaMachines: true } });
}

/** Sets one person's parts and Plan vs Actual machines (neither = removed from the list) and logs the change with its date. */
export async function setAccess(db: Db, f: { email: string; name: string; parts: string[]; pvaMachines?: string[]; note?: string }, by: string) {
  const email = f.email.trim().toLowerCase();
  const parts = cleanParts(f.parts);
  const was = await db.cardAccess.findUnique({ where: { email } });
  const machines = f.pvaMachines ? cleanMachines(f.pvaMachines) : (was?.pvaMachines ?? []);
  const gone = !parts.length && !machines.length;
  if (!was && gone) return { changed: false };
  if (was && was.parts.join() === parts.join() && was.pvaMachines.join() === machines.join() && (f.name.trim() || was.name) === was.name && (f.note ?? was.note) === was.note) return { changed: false };
  await db.$transaction(async (tx) => {
    if (gone) await tx.cardAccess.delete({ where: { email } });
    else await tx.cardAccess.upsert({ where: { email }, create: { email, name: f.name.trim() || email, parts, pvaMachines: machines, note: f.note ?? "", updatedBy: by }, update: { name: f.name.trim() || was!.name, parts, pvaMachines: machines, note: f.note ?? was!.note, updatedBy: by } });
    await tx.cardAccessLog.create({ data: { email, oldParts: was?.parts ?? [], newParts: parts, oldMachines: was?.pvaMachines ?? [], newMachines: machines, by } });
  });
  return { changed: true };
}
