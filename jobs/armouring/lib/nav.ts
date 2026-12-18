// The app's navigation (user, 11-Dec-26: "business flow is the top navbar, sidebar is the sub process"). Level 1, the blue
// top bar: the order's 8 stages (the Business Flow). Level 2, the sidebar: the stage's sub-processes, each with its own
// sub-tabs under it. Level 3, a tab row on the page itself (components/dash/sidebar.tsx PageTabs): a sub-tab's own pages.
// A page is listed once. Paths are under /<plant> unless `abs` (Business Flow and admin pages are company-wide).
import type { PlantId } from "./plants.ts";
import { tenderSide } from "./tender/pages.ts";
import { marketingSide } from "./marketing/pages.ts";
import { KHG_SECTIONS } from "./khg-unit/sections.ts";
import { DIST_SIDE } from "./dist/pages.ts";

/** Icon names the sidebar knows (components/dash/sidebar.tsx maps them to lucide icons). */
export type IconName =
  | "factory" | "users" | "cylinder" | "wrench" | "book" | "calendar" | "inbox" | "layers" | "home" | "trophy"
  | "timer" | "user-check" | "file-text" | "mail" | "file-signature" | "message" | "help" | "user-cog" | "card" | "history";

/**
 * A sidebar entry. `path` as SubTab's; with `query` it is active only with those search params. `href` replaces the
 * link built from path (e.g. to carry ?issue=). `children` are its sub-items.
 */
export type SideItem = {
  label: string;
  path: string;
  icon?: IconName;
  abs?: boolean;
  exact?: boolean;
  query?: Record<string, string>;
  href?: string;
  /** Waiting items, shown in red. */
  badge?: number;
  /** How many rows the entry holds, shown muted (a view's size). */
  count?: number;
  /** Set by the page when it knows (e.g. which card is shown); otherwise worked out from the URL. */
  current?: boolean;
  children?: SideItem[];
};
export type SubTab = { label: string; path: string; icon?: IconName; /** Only this page, not the pages under it. */ exact?: boolean; abs?: boolean; side?: SideItem[]; /** Opened by this page's grant: not a page to grant by itself (lib/access/pages.ts). */ of?: string };
export type Stage = { key: string; label: string; subs: SubTab[] };

const CARDS_SIDE: SideItem[] = [
  { label: "Production Cards", path: "/cards/folder", icon: "layers" },
  { label: "Plan vs Actual", path: "/cards/plan-actual", icon: "timer" },
  { label: "Production", path: "/cards/production", icon: "factory" },
  { label: "Labour", path: "/cards/labour", icon: "users" },
  { label: "Drum requirement", path: "/cards/drum-requirement", icon: "cylinder" },
  { label: "Drum assembly", path: "/cards/drum-assembly", icon: "wrench" },
  { label: "Card 1 rules", path: "/cards/rules", icon: "book" },
];
/** Cable mfg unit new (MD's Kharagpur expansion brief "Cable Manufacturing unit New", 14-Dec-26): one page per sub-head. */
const KHG_UNIT_SIDE: SideItem[] = KHG_SECTIONS.map((x) => ({ label: x.label, path: `/khg-unit/${x.slug}`, icon: x.icon }));
const CLUB_SIDE: SideItem[] = [
  { label: "Plan", path: "/club-run", icon: "calendar", exact: true },
  { label: "New orders", path: "/club-run/inbox", icon: "inbox" },
  { label: "Lots & orders", path: "/club-run/lots", icon: "layers" },
  { label: "Rules", path: "/club-run/rules", icon: "book" },
];
/** Drum purchase (guide 6.2): the requirement board, requisitions with approval, and the masters. */
const DRUM_SIDE: SideItem[] = [
  { label: "Requirement", path: "/drum-purchase", icon: "cylinder", exact: true },
  { label: "Requisitions", path: "/drum-purchase/requisitions", icon: "inbox" },
  { label: "Production entry", path: "/drum-purchase/production", icon: "factory" },
  { label: "Wrong entries", path: "/drum-purchase/flags", icon: "help" },
  { label: "Masters", path: "/drum-purchase/masters", icon: "book" },
];
/** The Business Flow overview pages; each stage's own flow page is in that stage. */
const FLOW_SIDE: SideItem[] = [
  { label: "Flow home", path: "/flow", icon: "home", abs: true, exact: true },
  { label: "Profit by order", path: "/flow/profit", icon: "trophy", abs: true },
  { label: "Response time", path: "/flow/response", icon: "timer", abs: true },
  { label: "Who holds what", path: "/flow/accountability", icon: "user-check", abs: true },
];
/** Admin pages (signed-in admins only, proxy.ts): no stage, just the sidebar. */
const ADMIN_SIDE: SideItem[] = [
  { label: "Feedback", path: "/admin/feedback", icon: "message", abs: true },
  { label: "Unanswered questions", path: "/admin/assistant", icon: "help", abs: true },
  { label: "Users", path: "/admin/users", icon: "user-cog", abs: true },
  { label: "Usage log", path: "/admin/usage", icon: "history", abs: true },
  { label: "WhatsApp log", path: "/admin/whatsapp", icon: "message", abs: true },
  { label: "Page status", path: "/admin/page-status", icon: "file-text", abs: true },
];

const flow = (label: string, path: string): SubTab => ({ label, path, abs: true, icon: "trophy" });

/** The stages for one plant: the same for every plant (user, 12-Dec-26) except Cable mfg unit new, Kharagpur only (user, 14-Dec-26); a plant's extra pages (lib/plants.ts) are hidden, reachable by URL. */
export const stages = (plant: PlantId): Stage[] => [
  // Before an enquiry: tender to bid (MD mail 14-Dec-26, Marketing module; Developer Guide §2: placed before Enquiry).
  { key: "marketing", label: "0 Marketing", subs: [{ label: "Marketing desk", path: "/marketing", abs: true, icon: "file-text", side: marketingSide() }, flow("Tender flow", "/flow/tenders")] },
  // Purchase (user, 16-Dec-26): its own stage before an enquiry; pages to come (logic from the user).
  { key: "purchase", label: "0 Purchase", subs: [{ label: "Purchase", path: "/purchase", abs: true, icon: "inbox" }] },
  { key: "enquiry", label: "1 Enquiry", subs: [{ label: "Enquiry desk", path: "/enquiry", abs: true, icon: "inbox", side: tenderSide("enquiry") }, { label: "Standard CSD", path: "/enquiry/standard-csd", abs: true, of: "/enquiry", icon: "layers" }, { label: "Type test reports", path: "/enquiry/type-test-reports", abs: true, of: "/enquiry", icon: "file-text" }, flow("Enquiry flow", "/flow/enquiries"), { label: "Order mails", path: "/factory/mails", icon: "mail" }] },
  { key: "quotation", label: "2 Quotation", subs: [{ label: "Quotation desk", path: "/quotation", abs: true, icon: "file-signature", side: tenderSide("quotation") }, flow("Quotation flow", "/flow/quotations"), { label: "Stage cost", path: "/factory/cost", icon: "trophy" }] },
  {
    key: "contract",
    label: "3 Contract",
    subs: [
      { label: "Contract desk", path: "/contract", abs: true, icon: "file-signature", side: tenderSide("contract") },
      flow("Contract flow", "/flow/contracts"),
      { label: "Orders", path: "/factory/orders", icon: "card" },
      { label: "Ordered items", path: "/factory/items", icon: "layers" },
      { label: "Drawings", path: "/factory/drawings", icon: "file-text" },
    ],
  },
  {
    key: "mc",
    label: "4 MC",
    subs: [
      { label: "MC to production order", path: "/factory/mc", icon: "file-text" },
      { label: "BOM checks", path: "/factory/bom", icon: "book" },
    ],
  },
  {
    key: "production",
    label: "5 Production",
    subs: [
      { label: "Cards", path: "/cards", icon: "card", side: CARDS_SIDE },
      { label: "Club & Run", path: "/club-run", icon: "calendar", side: CLUB_SIDE },
      { label: "Drum purchase", path: "/drum-purchase", icon: "cylinder", side: DRUM_SIDE },
      { label: "PPC", path: "/ppc", icon: "layers" },
      { label: "Material in", path: "/factory/material", icon: "inbox" },
      { label: "Steel to bobbin", path: "/factory/steel", icon: "cylinder" },
      { label: "Factory home", path: "/factory", icon: "home", exact: true },
      // Kharagpur's expansion brief: Kharagpur only (user, 14-Dec-26).
      ...(plant === "kgp" ? [{ label: "Cable mfg unit new", path: "/khg-unit", icon: "factory", side: KHG_UNIT_SIDE } satisfies SubTab] : []),
    ],
  },
  // After production: inspection call, nomination, inspection report (user, 14-Dec-26).
  { key: "inspection", label: "6 Inspection call", subs: [{ label: "Offers to raise", path: "/factory/offers", icon: "user-check" }] },
  { key: "nomination", label: "7 Nomination", subs: [{ label: "Cut-section", path: "/factory/samples", icon: "layers" }] },
  { key: "report", label: "8 Inspection report", subs: [{ label: "Inspection to DI", path: "/factory/di", icon: "file-text" }] },
  { key: "dispatch", label: "9 Dispatch instruction", subs: [{ label: "Logistics", path: "/logistics", abs: true, icon: "calendar", side: [...tenderSide("logistics"), { label: "Rate chart", path: "/logistics/rate-chart", icon: "file-text", abs: true }] }] }, // Rate chart: the transporter delivery log (user, 16-Dec-26)
];

/** Pages outside the stages, at the right end of the stage row; their sidebar is their own pages. */
export const SIDE_TABS: SubTab[] = [
  { label: "Flow overview", path: "/flow", abs: true, side: FLOW_SIDE },
  { label: "Masters", path: "/masters", abs: true, side: tenderSide("masters") },
  { label: "Asset", path: "/asset", abs: true, side: tenderSide("asset") },
  // EPC projects: the Invoice → Payment follow-up end of the flow (MD mail 14-Dec-26; docs/distribution-projects).
  { label: "Distribution projects", path: "/dist", abs: true, side: DIST_SIDE },
  // WhatsApp contacts of every party, Laser, GMD and others (user, 16-Dec-26).
  { label: "Contacts", path: "/contacts", abs: true },
  { label: "Connectors", path: "/connectors" },
];

type Place = { path: string; abs?: boolean; exact?: boolean };
const under = (at: string, path: string, exact?: boolean) => (exact ? at === path : at === path || at.startsWith(`${path}/`));
/** Where a tab or sidebar entry points. Cards opens on the production card. */
export const pathOf = (plant: PlantId, t: { path: string; abs?: boolean }) => (t.abs ? t.path : `/${plant}${t.path === "/cards" ? "/cards/production" : t.path}`);
const matches = (plant: PlantId, pathname: string, t: Place) =>
  t.abs ? under(pathname, t.path, t.exact) : (pathname === `/${plant}` || pathname.startsWith(`/${plant}/`)) && under(pathname.slice(plant.length + 1) || "/", t.path, t.exact);

/** The stage and sub-tab a path belongs to; the longest matching sub-tab wins. */
export function locate(plant: PlantId, pathname: string): { stage: Stage | null; sub: SubTab | null } {
  let best: { stage: Stage; sub: SubTab } | null = null;
  for (const stage of stages(plant))
    for (const sub of stage.subs) if (matches(plant, pathname, sub) && (!best || sub.path.length > best.sub.path.length)) best = { stage, sub };
  return best ?? { stage: null, sub: null };
}

/** The right-end tab a path belongs to, when no stage holds it (/flow/enquiries is stage 1, /flow/profit the overview). */
export const sideTabOf = (plant: PlantId, pathname: string) => (locate(plant, pathname).stage ? null : SIDE_TABS.find((t) => matches(plant, pathname, t)) ?? null);

/** May the reader open this page (lib/access/pages.ts: a page's key is its path)? The nav shows only those. */
export type MayOpen = (key: string) => boolean;
const ALL: MayOpen = () => true;

/** The stages the reader may open: each keeps the pages they may open; a stage with none is left out. */
export const visibleStages = (plant: PlantId, may: MayOpen = ALL) =>
  stages(plant).flatMap((s) => {
    const subs = s.subs.filter((t) => may(t.of ?? t.path));
    return subs.length ? [{ ...s, subs }] : [];
  });
export const visibleSideTabs = (may: MayOpen = ALL) => SIDE_TABS.filter((t) => may(t.path));

/** The sidebar for a path: the stage's sub-processes with their sub-tabs under them, or null (no sidebar drawn). */
export function sideFor(plant: PlantId, pathname: string, may: MayOpen = ALL): SideItem[] | null {
  if (pathname.startsWith("/admin")) return ADMIN_SIDE.filter((i) => may(i.path));
  const { stage } = locate(plant, pathname);
  if (stage) return stage.subs.filter((t) => may(t.of ?? t.path)).map(({ side, ...s }) => ({ ...s, children: side }));
  return sideTabOf(plant, pathname)?.side ?? null;
}

/** Is a sidebar entry the page shown? Entries with `query` need those params too; the longest path wins among siblings. */
export const sideActive = (plant: PlantId, pathname: string, search: URLSearchParams, i: SideItem) =>
  matches(plant, pathname, i) && Object.entries(i.query ?? {}).every(([k, v]) => search.get(k) === v);

/** Where a stage tab leads: its first sub-tab. */
export const stageHref = (plant: PlantId, stage: Stage) => pathOf(plant, stage.subs[0]);
export const subHref = pathOf;

/** The same page on another plant, or that plant's Club & Run when the page is the first plant's own. */
export function samePageOn(target: PlantId, from: PlantId, pathname: string) {
  const rest = pathname.slice(from.length + 1);
  const { sub } = locate(target, `/${target}${rest}`);
  return sub && !sub.abs ? `/${target}${rest}` : `/${target}/club-run`;
}

export type SideExtra = Record<string, Partial<Pick<SideItem, "badge" | "count" | "children" | "href" | "current">>>;

/** The page's counts and sub-items on the configured entries. A page's own children are taken as given: views share their parent's path, so expanding them again never ends. */
export function withExtra(items: SideItem[] | null, extra: SideExtra): SideItem[] | null {
  const add = (i: SideItem): SideItem => ({ ...i, ...extra[i.path], children: extra[i.path]?.children ?? i.children?.map(add) });
  return items?.map(add) ?? null;
}
