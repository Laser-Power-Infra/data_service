// The usage log (user, 10-Dec-26 item 2): who signed in, viewed a page or changed something, when, where, and what.
// Pure: shapes one usage_log row. Written by lib/access/usage-log.ts; listed on /admin/usage.

export const USAGE_KINDS = ["login", "view", "edit"] as const;
export type UsageKind = (typeof USAGE_KINDS)[number];

/** Who a change made by Claude or a script is recorded as. */
export const CLAUDE_WHO = "Claude (draft)";

export type UsageWho = { id?: string | null; email?: string | null; name?: string | null } | null | undefined;
export type UsageEntry = { kind: UsageKind; screen: string; what?: string | null; field?: string | null; old?: unknown; new?: unknown };
export type UsageRow = { userId: string | null; email: string | null; who: string; kind: UsageKind; screen: string; what: string | null; field: string | null; oldValue: string | null; newValue: string | null };

const MAX_PATH = 300;
const MAX_TEXT = 200;
const MAX_VALUE = 2000;

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const textOr = (v: string | null | undefined, n: number) => (v == null || v === "" ? null : cut(String(v), n));

/** A stored value: text as is, anything else as JSON; null and undefined stay null. Long values are cut. */
export function valueText(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return cut(v, MAX_VALUE);
  try {
    return cut(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)) ?? String(v), MAX_VALUE);
  } catch {
    return cut(String(v), MAX_VALUE);
  }
}

/** The page's path only: no query, no hash, no host. "" when it is not a path of this app. */
export function screenPath(raw: string | null | undefined): string {
  const s = String(raw ?? "").trim();
  if (!s.startsWith("/") || s.startsWith("//")) return "";
  const path = s.split(/[?#]/)[0];
  return /^\/[\w\-./~%[\]@:]*$/.test(path) ? cut(path, MAX_PATH) : "";
}

/** An MCP tool call that changes something (lib/mcp/server.ts): every tool but the list_* and read_* ones. */
export const isMcpWrite = (tool: unknown): tool is string => typeof tool === "string" && tool !== "" && !/^(list|read)_/.test(tool);

/**
 * One usage_log row. `who` is the signed-in user (name, else email), or a label such as CLAUDE_WHO for Claude and
 * scripts. An email-looking label is kept as the email too, so a change logged with only an email still filters by user.
 */
export function usageRow(who: UsageWho | string, e: UsageEntry): UsageRow {
  const u = typeof who === "string" ? (who.includes("@") ? { email: who } : { name: who }) : (who ?? {});
  const email = textOr(u.email?.toLowerCase(), MAX_TEXT);
  return {
    userId: textOr(u.id, MAX_TEXT),
    email,
    who: textOr(u.name, MAX_TEXT) ?? email ?? "unknown",
    kind: e.kind,
    screen: screenPath(e.screen) || cut(String(e.screen ?? ""), MAX_PATH),
    what: textOr(e.what, MAX_TEXT),
    field: textOr(e.field, MAX_TEXT),
    oldValue: valueText(e.old),
    newValue: valueText(e.new),
  };
}
