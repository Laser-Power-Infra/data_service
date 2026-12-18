// Who may open a Cable mfg unit new page (Puja, 14-Dec-26). Pure: used by the shell and tests.
// Admin and directors (view.all) open every section; the "capgoods" login opens only its one desk, the Capital goods
// purchase page (lib/access/roles.ts onlyPath); everyone else none.
import { can, onlyPath } from "../access/roles.ts";

/** The path of a Cable mfg unit new section (Kharagpur only). */
export const khgSectionPath = (slug: string) => `/kgp/khg-unit/${slug}`;

/** May this reader open the section `slug`? */
export const mayOpenKhgSection = (user: { role?: string | null } | null | undefined, slug: string) =>
  !!user && (can(user, "view.all") || onlyPath(user.role) === khgSectionPath(slug));

/** Where a one-desk login whose desk is a Cable mfg unit new section goes instead of another section; null for anyone else. */
export const khgHomeOf = (user: { role?: string | null } | null | undefined) => {
  const only = user ? onlyPath(user.role) : null;
  return only?.startsWith(khgSectionPath("")) ? only : null;
};
