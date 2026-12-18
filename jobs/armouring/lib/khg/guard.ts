// Who may write from the Cable mfg unit new apps (docs/khg-apps-rules.md section 1), checked on the server by every
// action before it touches a sheet. A writer: signed in, admin or director (the pages' own readers), never a view-only
// login ("cards", "capgoods"). MD-only actions: the MD's e-mail (lib/khg/md.ts), never the admin role.
import "server-only";
import { auth } from "@/auth";
import { can, VIEW_ONLY, viewOnly } from "../access/roles.ts";
import { cookies } from "next/headers";
import { clearLive, FRESH_COOKIE, FRESH_SECONDS } from "./live-read.ts";
import { isMd, MD_ONLY } from "./md.ts";
import { sheetIO, writeConfigured } from "./sheet-io.ts";
import { runWriteSet, type WriteOp, type WriteResult } from "./write.ts";

export const NOT_CONFIGURED = "Not configured: the Google service account is not set on this server.";
export type KhgPerms = { signedIn: boolean; write: boolean; md: boolean; configured: boolean };

type U = { role?: string | null; email?: string | null } | null | undefined;
/** Why this user may not write; null when he may. Pure. */
export function writeRefusal(user: U, mdOnly = false): string | null {
  if (!user) return "Sign in first.";
  if (viewOnly(user)) return VIEW_ONLY;
  if (!can(user, "view.all")) return "This project is open to the MD, the directors and the admin only.";
  if (mdOnly && !isMd(user)) return MD_ONLY;
  return null;
}
/** What the app shows its reader: which controls are live. The server checks again on every action. */
export const permsOf = (user: U, configured: boolean): KhgPerms => ({ signedIn: !!user, write: configured && !writeRefusal(user), md: configured && !writeRefusal(user, true), configured });
export const khgPerms = async (): Promise<KhgPerms> => permsOf((await auth())?.user, writeConfigured());

/**
 * One action of an app: checks the user (MD-only when asked), runs the write-set and drops the 30 s read cache so the
 * page shows the change. `ops` is built after the check, from the signed-in e-mail. Never throws.
 */
export async function khgWrite(o: { actionId: string; mdOnly?: boolean; ops: (email: string) => WriteOp[] | string | Promise<WriteOp[] | string> }): Promise<WriteResult> {
  const user = (await auth())?.user;
  const no = writeRefusal(user, o.mdOnly);
  if (no) return { ok: false, reason: "refused", message: no };
  if (!writeConfigured()) return { ok: false, reason: "refused", message: NOT_CONFIGURED };
  const email = user!.email ?? "";
  if (!email) return { ok: false, reason: "refused", message: "Your login has no e-mail address." };
  try {
    const ops = await o.ops(email);
    if (typeof ops === "string") return { ok: false, reason: "refused", message: ops };
    const r = await runWriteSet(sheetIO(), { actionId: o.actionId, user: email, ops });
    if (r.ok) {
      clearLive();
      // other servers still hold their own 30 s read: this reader's next loads skip it (lib/khg/live-read.ts)
      try {
        (await cookies()).set(FRESH_COOKIE, "1", { maxAge: FRESH_SECONDS, httpOnly: true, sameSite: "lax", path: "/" });
      } catch {
        /* not in a request that can set a cookie: the cache simply ages out */
      }
    }
    return r;
  } catch {
    return { ok: false, reason: "failed", message: "The change could not be made just now. Nothing was written." };
  }
}
