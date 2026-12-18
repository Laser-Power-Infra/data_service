// Who may get a new account (audit 16-Dec-26): only company emails. ALLOWED_GOOGLE_DOMAIN may list several, comma-separated.
// An email that already has a user row may still sign in with Google (a developer adds an outsider by hand). Pure: tests.

export const allowedDomains = (env = process.env.ALLOWED_GOOGLE_DOMAIN) =>
  (env || "laserpowerinfra.com").split(",").map((d) => d.trim().toLowerCase()).filter(Boolean);

/** The email is at one of the allowed domains (exactly, not a look-alike such as x@evil-laserpowerinfra.com). */
export const domainAllowed = (email: string | null | undefined, domains = allowedDomains()) =>
  !!email && domains.includes(email.trim().toLowerCase().split("@").pop() ?? "");
