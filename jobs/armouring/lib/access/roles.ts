// Users, roles and permissions (user, 10-Dec-26 item 2): one model for the whole app. DRAFT – MD Sir to confirm.
// A page or action asks can(user, "<permission>"); it never compares role names itself. Factory entry rights stay in
// lib/factory/rights.ts (per user, defaulting from the role). Pure: used by server code, client tables and tests.

export const DRAFT_NOTE = "Draft – MD Sir to confirm";

import type { Role } from "../generated/prisma/enums.ts";

export const PERMISSIONS = [
  { key: "view.all", label: "View everything", hint: "Every page and table, also those kept to a few roles" },
  { key: "view.profit", label: "View profit", hint: "Profit and margins by order and business" },
  { key: "view.comparatives", label: "View comparatives", hint: "Competitor rates and comparatives" },
  { key: "view.costing", label: "View costing", hint: "Cost sheets, GTP, drum and freight" },
  { key: "view.usage", label: "View usage log", hint: "Who signed in, viewed and changed what (/admin/usage)" },
  { key: "view.asset", label: "View asset", hint: "Car maintenance (Asset pages)" },
  { key: "view.dist", label: "View Distribution Projects", hint: "EPC project bills, receipts, retention, contractors and site progress (/dist)" },
  { key: "edit.costing", label: "Edit costing", hint: "Enter and review cost sheets" },
  { key: "edit.gtp", label: "Edit GTP / CSD", hint: "GTP and CSD entry and review" },
  { key: "edit.drum", label: "Edit drum", hint: "Drum choice and drum cost" },
  { key: "edit.freight", label: "Edit freight", hint: "Freight quotes and actuals" },
  { key: "edit.quotationNo", label: "Fill quotation no.", hint: "Enter the quotation no. against an enquiry" },
  { key: "edit.quotationStatus", label: "Edit quotation status", hint: "Quotation status and follow-up" },
  { key: "edit.itemProposal", label: "Edit item proposal", hint: "Technical item proposal" },
  { key: "edit.tender", label: "Edit tenders", hint: "Tender quotations update" },
  { key: "edit.enquiry", label: "Enter enquiries", hint: "Enquiry entry" },
  { key: "edit.enquiryRows", label: "Edit enquiry list cells", hint: "The editable cells of the Enquiries list (Allocated To, Status, Email, Subject, Contact, Reverse Auction, Lost / Still Scope)" },
  { key: "edit.marketingInput", label: "Edit marketing inputs", hint: "The marketing-input columns only" },
  { key: "edit.settings", label: "Edit settings", hint: "Business settings and thresholds (settings table)" },
  { key: "edit.system", label: "Edit system", hint: "System set-up: sync schedules, technical switches" },
  { key: "edit.connections", label: "Edit data connections", hint: "Connect sources and start a sync" },
  { key: "edit.distFollowup", label: "Follow up project bills", hint: "Log a contact and move the stage on own bills and own projects' bills (/dist)" },
  { key: "edit.distOwner", label: "Assign bill owners", hint: "Set or change the follow-up owner of a project bill and the HOD of a project (/dist)" },
  { key: "edit.distAudit", label: "Audit remark on project flags", hint: "Write an audit remark on a Distribution Projects red flag (/dist/flags)" },
  { key: "edit.users", label: "Manage users", hint: "Users, roles and the admin pages" },
  { key: "approve", label: "Approve", hint: "The MD's approvals (lots, decisions)" },
] as const;
export type Permission = (typeof PERMISSIONS)[number]["key"];
export const isPermission = (s: string): s is Permission => PERMISSIONS.some((p) => p.key === s);
const ALL = PERMISSIONS.map((p) => p.key) as Permission[];

export type RoleDef = { key: string; label: string; who: string; description: string; permissions: readonly Permission[]; legacy?: true };

/** Business roles (draft), then the roles the app had before 10-Dec-26 (kept as they were). */
export const ROLE_DEFS: readonly RoleDef[] = [
  { key: "admin", label: "Admin", who: "Puja", description: "View and change everything: approvals, settings, thresholds, users.", permissions: ALL },
  {
    key: "director",
    label: "Director",
    who: "Deepak Goel (MD Sir), Devesh Goel, Akshat Goel",
    description: "View everything, incl. comparatives and profit; no edit, except assigning the owner of a project bill.",
    // Distribution Projects guide section 6 (MD mail 14-Dec-26): directors read all and change bill owners.
    permissions: ["view.all", "view.profit", "view.comparatives", "view.costing", "view.usage", "view.dist", "edit.distOwner"],
  },
  { key: "costing", label: "Costing", who: "Touhid Alam", description: "Costing edit and review, GTP, drum, freight; fills the quotation no.", permissions: ["view.costing", "edit.costing", "edit.gtp", "edit.drum", "edit.freight", "edit.quotationNo"] },
  { key: "quotation", label: "Quotation status", who: "Pritikana Maity", description: "Quotation status and follow-up edit; costing view only.", permissions: ["view.costing", "edit.quotationStatus"] },
  { key: "technical", label: "Technical", who: "Soumyashree Samanta, Soumitra Dey", description: "Item proposal and GTP / CSD review edit; costing view.", permissions: ["view.costing", "edit.itemProposal", "edit.gtp"] },
  { key: "tender", label: "Tender", who: "Chandan Paul", description: "Tender quotations update; the rest view only.", permissions: ["view.costing", "edit.tender"] },
  { key: "enquiry", label: "Enquiry entry", who: "Marketing and laser entry staff", description: "Enquiry entry and the marketing-input columns only.", permissions: ["edit.enquiry", "edit.marketingInput"] },
  // Puja 15-Dec-26: the developers code the app, so they have every right, as the admin (was the "it" role).
  { key: "developer", label: "Developer", who: "Bidyut, Asmita, Minmoy, Mohanish", description: "Codes the app: view and change everything, as the admin.", permissions: ALL },
  // laser-tender ASSET role (proxy.ts:1): car maintenance only; every other signed-in page and table is closed to it.
  { key: "asset", label: "Asset", who: "Car maintenance staff", description: "Car maintenance only (Asset pages); nothing else.", permissions: ["view.asset"] },
  // Distribution Projects (guide section 6, MD mail 14-Dec-26). A HOD is the user named on a project, a follow-up owner the user named on a bill:
  // both hold this role and write only on their own. shortcut: they read every project, until open point 7 (who sees which projects / states) is answered.
  { key: "projects", label: "Projects", who: "Project HODs and bill follow-up owners", description: "Distribution Projects: view, and follow up own bills and own projects' bills.", permissions: ["view.dist", "edit.distFollowup"] },
  { key: "accounts", label: "Accounts", who: "Accounts", description: "Distribution Projects: view all bills and receipts. Allocation, CN / DN and JV stay in ERP.", permissions: ["view.dist"] },
  { key: "audit", label: "Audit", who: "Meghdut Bhattacharya (internal audit)", description: "Distribution Projects: view everything; change nothing except an audit remark on a flag.", permissions: ["view.dist", "edit.distAudit"] },
  // Puja 14-Dec-26: view and download the Kharagpur and Poly Park production cards only; every card action refuses it (lib/cards/edit-guard.ts).
  { key: "cards", label: "Cards (view only)", who: "Jayanta Ghosh (Poly Park)", description: "Kharagpur and Poly Park production cards: view and download only; no edit, nothing else.", permissions: [] },
  // Puja 14-Dec-26: the Capital goods purchase page of Cable mfg unit new (/kgp/khg-unit/capital-goods) and its tables only, view only.
  { key: "capgoods", label: "Capital goods (purchase)", who: "Avirup (purchase3), Arpan (UIC)", description: "Cable mfg unit new – Capital goods purchase page and its tables: view and download only; no edit, nothing else.", permissions: [] },
  // Puja 15-Dec-26: a normal user, not admin and not viewer; set in the database for now.
  // Puja 16-Dec-26: logistics staff (the transporter delivery log's ADMIN / OPERATOR): read the work pages, change the logistics pages.
  { key: "logistics", label: "Logistics", who: "Logistics staff", description: "Logistics desk, with its Rate chart (deliveries): view and change; the rest view only.", permissions: [] },
  { key: "user", label: "User", who: "Normal signed-in staff", description: "Edits the editable cells of the Enquiries list; the rest view only.", permissions: ["edit.enquiryRows"] },
  { key: "viewer", label: "Viewer", who: "Anyone else signed in", description: "Read only.", permissions: [] },
  // Before 10-Dec-26: what they may enter is their Factory rights (lib/factory/rights.ts); Club & Run and the assistant read the role itself.
  { key: "planner", label: "Planner", who: "", description: "Factory: drawings, order mails, offers. Assistant: planning questions.", permissions: [], legacy: true },
  { key: "plant", label: "Plant", who: "", description: "Factory: material, steel, cut-section, drawings. Club & Run: Sent to plant.", permissions: [], legacy: true },
  { key: "operator", label: "Operator", who: "", description: "Factory: material, steel. Assistant: own machine only.", permissions: [], legacy: true },
  { key: "inspection", label: "Inspection", who: "", description: "Factory: cut-section. Assistant: own machine only.", permissions: [], legacy: true },
];

export const ROLE_KEYS = ROLE_DEFS.map((r) => r.key);
/** The roles with every right: the admin, and the developers who code the app (Puja 15-Dec-26). Code that checks for the admin asks this. */
export const FULL_ACCESS: readonly string[] = ["admin", "developer"];
export const fullAccess = (role: string | null | undefined) => FULL_ACCESS.includes(role ?? "");
export const isRole = (s: string): s is Role => ROLE_KEYS.includes(s);
export const roleDef = (role: string | null | undefined): RoleDef => ROLE_DEFS.find((r) => r.key === role) ?? ROLE_DEFS.find((r) => r.key === "viewer")!;
/** "Director (draft – MD Sir to confirm)"; a role from before 10-Dec-26 is shown by its name only. */
export const roleLabel = (role: string | null | undefined) => {
  const d = roleDef(role);
  return d.legacy ? d.label : `${d.label} (${DRAFT_NOTE.replace("Draft", "draft")})`;
};

/** A role's permissions; an unknown role has none. */
export const permissionsOf = (role: string | null | undefined): readonly Permission[] => ROLE_DEFS.find((r) => r.key === role)?.permissions ?? [];

/** May this user do it? Signed out: nothing. The one check pages and actions use. */
export const can = (user: { role?: string | null } | null | undefined, permission: Permission) => !!user && permissionsOf(user.role).includes(permission);

/** The view-only one-desk roles (Puja 14-Dec-26): "cards" (production cards), "capgoods" (Capital goods purchase page). */
export const VIEW_ONLY_ROLES: readonly string[] = ["cards", "capgoods"];
/** A view-only login: signed in, but every write action must refuse it. */
export const viewOnly = (user: { role?: string | null } | null | undefined) => !!user?.role && VIEW_ONLY_ROLES.includes(user.role);
export const VIEW_ONLY = "View only: your login can view and download, not change anything.";

/** The answer when the permission is missing. */
export const NO_PERMISSION = (permission: Permission) =>
  `You can view this, but not change it: it needs the "${PERMISSIONS.find((p) => p.key === permission)!.label}" permission (${permission === "edit.settings" ? "the admin" : "ask the admin"}).`;

/** The roles that have a permission, for table `roles` lists (lib/tables). */
export const rolesWith = (permission: Permission) => ROLE_DEFS.filter((r) => r.permissions.includes(permission)).map((r) => r.key as Role);

const ONLY_PATHS: Record<string, string> = { asset: "/asset", cards: "/dhulagori/cards", capgoods: "/kgp/khg-unit/capital-goods" };
/** A role kept to one desk (laser-tender proxy.ts:7-13): its path, or null when the role is not limited. */
export const onlyPath = (role: string | null | undefined): string | null => ONLY_PATHS[role ?? ""] ?? null;
