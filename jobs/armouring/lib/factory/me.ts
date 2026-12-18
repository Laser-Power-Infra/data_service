// The signed-in user with their Factory rights, for server actions and pages.
import { auth } from "@/auth";
import { can as canDo, type Permission } from "@/lib/access/roles";
import { rightsOf, type Right } from "./rights.ts";
import { fullAccess } from "../access/roles.ts";

/** `may`: the app-wide permissions of lib/access/roles.ts (e.g. edit.settings); `can`: the Factory rights. */
export type FactoryMe = { id: string; email: string; name: string | null; role: string; admin: boolean; rights: Right[]; can: (r: Right) => boolean; may: (p: Permission) => boolean };

export async function factoryMe(): Promise<FactoryMe | null> {
  const user = (await auth())?.user;
  if (!user?.email) return null;
  const rights = rightsOf(user);
  return { id: user.id, email: user.email, name: user.name ?? null, role: user.role, admin: fullAccess(user.role), rights, can: (r) => rights.includes(r), may: (p) => canDo(user, p) };
}
