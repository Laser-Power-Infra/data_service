// The MD of the KHG apps (docs/khg-apps-rules.md section 1): Deepak Goel, by his login e-mail. Role "admin" is shared by
// several logins, so every MD-only action is checked on the server by this address, never by the role.
export const MD_EMAIL = "deepak@laserpowerinfra.com";

/** Is this signed-in user the MD? */
export const isMd = (user: { email?: string | null } | null | undefined) => (user?.email ?? "").trim().toLowerCase() === MD_EMAIL;

export const MD_ONLY = "Only the MD (Deepak ji) can do this.";
