// GTP's own settings (user, 14-Dec-26): GTP_<NAME> first, so the deployment's existing SMARTSHEET_*, ANTHROPIC_API_KEY
// and N8N_GTP_* values, which other parts of the dashboard may use, are left as they are; the plain name is the fallback
// (the office machine and the old app's .env).
export const gtpEnv = (name: string): string | undefined => process.env[`GTP_${name}`]?.trim() || process.env[name]?.trim() || undefined;
