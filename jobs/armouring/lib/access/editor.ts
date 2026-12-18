import "server-only";
import type { Session } from "next-auth";
import { auth } from "@/auth";
import { VIEW_ONLY, viewOnly } from "./roles.ts";

// Writes outside the cards pages (Puja, 14-Dec-26): an action that lets "anyone signed in" change data asks requireEditor()
// first, so the view-only logins ("cards", "capgoods") are refused there too. Stricter checks (can(user, "..."), admin only) stay after it.

export const SIGN_IN = "Sign in first.";

export type Editor = Session["user"];

/** Why this reader may not write; null when he may. `signIn` is the signed-out message. */
export function editorRefusal(user: { role?: string | null } | null | undefined, signIn = SIGN_IN): string | null {
  if (!user) return signIn;
  if (viewOnly(user)) return VIEW_ONLY;
  return null;
}

/** The signed-in user who may write, or the reason he may not (a string). */
export async function requireEditor(signIn = SIGN_IN): Promise<Editor | string> {
  const user = (await auth())?.user;
  return editorRefusal(user, signIn) ?? user!;
}
