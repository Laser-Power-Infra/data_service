// Page access (user, 15-Dec-26): who may open which page, and who may change things on it. The grain is the sidebar's
// level 2: a stage's sub-processes, the right-end tabs and the admin pages. Anything under a page (its sidebar sub-items,
// its tab row, a row's own page) goes with that page. Set per user by a developer on /dev/access; a developer has all.
// Pure: used by proxy.ts, the nav, the table API and tests.
import { SIDE_TABS, stages } from "../nav.ts";
import { isPlant, type PlantId } from "../plants.ts";

export type Level = "read" | "write";
/** One user's pages: page key -> level. A page not listed is closed. */
export type Grants = Record<string, Level>;
export type AccessPage = { key: string; label: string; abs: boolean };
export type AccessSection = { key: string; label: string; pages: AccessPage[] };

const ADMIN: AccessPage[] = [
  { key: "/admin/feedback", label: "Feedback", abs: true },
  { key: "/admin/assistant", label: "Unanswered questions", abs: true },
  { key: "/admin/users", label: "Users", abs: true },
  { key: "/admin/usage", label: "Usage log", abs: true },
  { key: "/admin/whatsapp", label: "WhatsApp log", abs: true },
  { key: "/admin/page-status", label: "Page status", abs: true },
];

const page = (t: { label: string; path: string; abs?: boolean }): AccessPage => ({ key: t.path, label: t.label, abs: !!t.abs });

/** Every page that can be granted, by section, in the order of the top bar. Kharagpur's stages hold every page. */
export const ACCESS_SECTIONS: AccessSection[] = [
  ...stages("kgp").map((s) => ({ key: s.key, label: s.label, pages: s.subs.filter((t) => !t.of).map(page) })),
  { key: "other", label: "Other pages", pages: SIDE_TABS.map(page) },
  { key: "admin", label: "Admin", pages: ADMIN },
];
export const ACCESS_PAGES: AccessPage[] = ACCESS_SECTIONS.flatMap((s) => s.pages);
export const isPageKey = (k: string) => ACCESS_PAGES.some((p) => p.key === k);

const under = (at: string, path: string) => at === path || at.startsWith(`${path}/`);

/**
 * The page a URL belongs to: the longest page path that holds it (/enquiry/docket/X is the Enquiry desk, /kgp/cards/rules
 * is Cards). Plant pages match only under a plant, company-wide pages only without one. null = no page: developers only.
 */
export function pageKeyOf(pathname: string): string | null {
  const first = pathname.split("/")[1] ?? "";
  const plant = isPlant(first) ? (first as PlantId) : null;
  const rest = plant ? pathname.slice(plant.length + 1) || "/" : pathname;
  let best: AccessPage | null = null;
  for (const p of ACCESS_PAGES) if (p.abs === !plant && under(rest, p.key) && (!best || p.key.length > best.key.length)) best = p;
  return best?.key ?? (plant ? (PLANT_ALIASES.find(([a]) => rest === "/" ? a === "/" : a !== "/" && under(rest, a))?.[1] ?? null) : null);
}

/** Plant pages outside the top bar (lib/plants.ts extraTabs, reachable by URL) and the plant's root: checked as the page they belong to. */
const PLANT_ALIASES: [string, string][] = [
  ["/", "/club-run"],
  ...["/machines", "/capacity", "/check", "/strip-wire", "/ht-plan"].map((a): [string, string] => [a, "/club-run"]),
  ["/sfg", "/connectors"],
];

const FLOW = ["/flow", "/flow/tenders", "/flow/enquiries", "/flow/quotations", "/flow/contracts"];
/** Table name prefix -> the pages that show it; a reader of any of them may read it. Longest prefix wins. */
const TABLE_PAGES: [string, string[]][] = [
  ["mkt-", ["/marketing"]],
  ["dist-", ["/dist"]],
  ["flow-", FLOW],
  ["gtp-", ["/enquiry"]],
  ["khg-", ["/khg-unit"]],
  ["dp-", ["/drum-purchase"]],
  ["club-", ["/club-run"]],
  ["lots", ["/club-run"]],
  ["entries", ["/club-run"]],
  ["wait-", ["/club-run", "/ppc"]],
  ["work-", ["/club-run", "/ppc"]],
  ["cable-", ["/club-run", "/ppc"]],
  ["ppc-", ["/ppc"]],
  ["cards-", ["/cards"]],
  ["card-", ["/cards"]],
  ["dg-", ["/club-run"]],
  ["sfg-", ["/connectors"]],
  ["connectors", ["/connectors"]],
  ["master-contacts", ["/contacts"]],
  ["deliveries", ["/logistics"]],
  ["master-contacts", ["/contacts"]],
  ["offers-", ["/factory/offers"]],
  ["factory-", ACCESS_SECTIONS.flatMap((s) => s.pages).filter((p) => p.key.startsWith("/factory")).map((p) => p.key)],
  ["admin-users", ["/admin/users"]],
  ["admin-assistant", ["/admin/assistant"]],
  ["admin-usage", ["/admin/usage"]],
  ["admin-whatsapp", ["/admin/whatsapp"]],
  ["tq-log-", ["/logistics"]],
  ["tq-car", ["/asset"]],
  ["standard-csd", ["/enquiry", "/masters"]],
  ["type-test-reports", ["/enquiry", "/masters"]],
  // The tender tables open on the desks and inside an enquiry's row; the desk pages say which one first.
  ["tq-", ["/enquiry", "/quotation", "/contract", "/masters"]],
];
/** The pages a table is read on; [] = none known: developers only. */
export const tablePages = (table: string) =>
  TABLE_PAGES.filter(([p]) => table.startsWith(p)).sort((a, b) => b[0].length - a[0].length)[0]?.[1] ?? [];
export const canReadTable = (user: Reader, table: string) => isDeveloper(user) || tablePages(table).some((k) => canRead(user, k));

/** The developer role: every page, and the only role that opens /dev. Exact: the admin is not a developer. */
export const isDeveloper = (user: { role?: string | null } | null | undefined) => user?.role === "developer";

type Reader = { role?: string | null; pages?: Grants | null } | null | undefined;
export const canRead = (user: Reader, key: string | null) => !!user && (isDeveloper(user) || (!!key && !!user.pages?.[key]));
export const canWrite = (user: Reader, key: string | null) => !!user && (isDeveloper(user) || (!!key && user.pages?.[key] === "write"));

/** Where a reader lands: the first page they may open (Kharagpur for plant pages), or null when they have none. */
export function firstPage(user: Reader): string | null {
  const p = ACCESS_PAGES.find((x) => canRead(user, x.key));
  return p ? (p.abs ? p.key : `/kgp${p.key === "/cards" ? "/cards/production" : p.key}`) : null;
}

/** Pages that never need a grant: sign-in, the refusal page itself, the OAuth consent, the follow-up links sent by mail, and the transporters' page (its own sign-in: lib/freight/transporters.ts). */
const OPEN = ["/login", "/logout", "/signup", "/not-authorized", "/oauth", "/enquiry/followup", "/transporter"];
export const isOpenPath = (pathname: string) => OPEN.some((p) => under(pathname, p));

/** API routes that serve one page's data: checked as that page (read for GET, write otherwise). */
const API_PAGES: [string, string][] = [
  ["/api/gtp", "/enquiry"],
  ["/api/enquiry", "/enquiry"],
  ["/api/costing-run", "/quotation"],
  ["/api/marketing", "/marketing"],
  ["/api/freight-auction", "/logistics"],
];
/** Scheduler routes under a page's API: no session, they check Bearer JOB_SECRET themselves (lib/tender/sync/job-auth.ts); the mail feed checks its own key or the reader's grant (lib/tender/mail-feed.ts). */
const JOB_APIS = ["/api/gtp/docket", "/api/marketing/tenders/sync", "/api/enquiry/mail-feed"];
/** The page an API path is checked as; undefined = not one page's API: the route checks its caller itself (tables, jobs, assistant). */
export const apiPageOf = (pathname: string) => (JOB_APIS.some((j) => under(pathname, j)) ? undefined : API_PAGES.find(([api]) => under(pathname, api))?.[1]);

const WORK = ACCESS_PAGES.filter((p) => !p.key.startsWith("/admin")).map((p) => p.key);
const ADMIN_KEYS = ADMIN.map((p) => p.key);
const T = (read: string[], write: string[] = []) => ({ read, write });
/** What each role starts with: the pages it opens and those it changes. The migration 20261215270000_page_access gave users these. */
const ROLE_PAGES: Record<string, { read: string[]; write: string[] }> = {
  admin: T([...WORK, ...ADMIN_KEYS], [...WORK, ...ADMIN_KEYS]),
  director: T([...WORK, "/admin/usage"], ["/dist"]),
  costing: T(WORK, ["/quotation"]),
  quotation: T(WORK, ["/quotation"]),
  technical: T(WORK, ["/enquiry"]),
  tender: T(WORK, ["/quotation", "/marketing"]),
  enquiry: T(WORK, ["/enquiry", "/marketing"]),
  user: T(WORK, ["/enquiry"]),
  logistics: T(WORK, ["/logistics"]),
  viewer: T(WORK),
  projects: T(["/dist"], ["/dist"]),
  accounts: T(["/dist"]),
  audit: T(["/dist"], ["/dist"]),
  asset: T(["/asset"]),
  cards: T(["/cards"]),
  capgoods: T(["/khg-unit"]),
  planner: T(WORK, ["/club-run", "/factory/drawings", "/factory/mails", "/factory/offers"]),
  plant: T(WORK, ["/club-run", "/factory/material", "/factory/steel", "/factory/samples", "/factory/drawings"]),
  operator: T(WORK, ["/factory/material", "/factory/steel"]),
  inspection: T(WORK, ["/factory/samples"]),
};
/** A role's starting pages as grants; a developer needs none. */
export function rolePages(role: string): Grants {
  const t = ROLE_PAGES[role] ?? T([]);
  return Object.fromEntries([...new Set([...t.read, ...t.write])].map((k): [string, Level] => [k, t.write.includes(k) ? "write" : "read"]));
}
