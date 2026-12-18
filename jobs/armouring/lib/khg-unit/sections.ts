// Sub-heads of the "Cable mfg unit new" tab (Puja, 14-Dec-26), in her order; each page shows its section of the MD's
// brief "Cable Manufacturing unit New" (lib/khg-unit/data.ts, `no` = the brief's section number) and its data from the
// KHG website database (schema khg, loaded by npm run khg:sync). Pure.
import type { IconName } from "../nav.ts";

/** A subject tracker sheet (Developer Guide 3.3). `shared`: readable by the app's service account (loaded); else not yet. */
export type Tracker = { name: string; sheetId: string; shared: boolean };

export type KhgSection = {
  slug: string;
  label: string;
  no: string;
  icon: IconName;
  /** Capital Goods Vendor Master vendor tabs of this subject: its vendors and the mails to them. */
  tabs?: readonly string[];
  /** The whole purchase module (items, vendors, mails, offers, compare, pending, MD checklist, quotations). */
  purchase?: true;
  /** The call list (calls due, not responding, call log, alerts, Stop switch). */
  calls?: true;
  /** Extruder service engineers (Capital Goods Vendor Master tab). */
  engineers?: true;
  trackers?: readonly Tracker[];
  /** Subject tracker rows (schema khg) shown on the page, one group each. `key`: subject codes joined by "," and, after
   *  "~", a word the activity title must contain; `activitiesOnly`: no gates, meeting updates or items for the group. */
  groups?: readonly { title: string; key: string; activitiesOnly?: true }[];
  /** The Shed A, B, C full layout drawing (lib/khg-unit/shed-layout.ts). */
  layout?: true;
  /** Land filling daily entries and cost; the boundary wall sheet. */
  landfill?: true;
  /** Drum storage cages A, B, C, M. */
  cages?: true;
};

const T = {
  expansion: { name: "Kharagpur Expansion – Capacity Enhancement Tracker", sheetId: "1Z4slaGeYNXHO0glHS5lZZvkIzJuZLKemWgB5myIfvPo", shared: false },
  building: { name: "CCV Line Building Tracker (civil)", sheetId: "1fH7tO6RNUlNsraVkMd5z3sPUEh-LzeY8e6n9QQYLDN8", shared: false },
  extruder: { name: "CCV Line Extruder Assembly Tracker", sheetId: "1RJXMlI7NsO7Out5jFXDyEMMPJdDrGHeXm0ETG6DIkPI", shared: false },
  landfill: { name: "Land Filling and Landscaping Tracker", sheetId: "1U_iSHSeLGB8F7cBdZ1k80p_9jenkPCBv91ea55My64o", shared: false },
  wall: { name: "KHG – Boundary Wall Assessment (Sun City side)", sheetId: "1NgEAbIgtXvXDNQ4e_A6eegPMLV5Ryb3gT8ZscOz8FoQ", shared: false },
  cages: { name: "Kharagpur – Drum Storage Cage Tracker", sheetId: "1gdGL6EyRxwMEH_vsffEFro1eByzE4yZP82EWYyXzI34", shared: false },
  calls: { name: "Vendor Call List", sheetId: "174Ba3ki1kPju6G8zBIA8-RZ122hPlJAaRmjjsZFPN2I", shared: false },
  vendorMaster: { name: "Capital Goods Vendor Master", sheetId: "1P3jGiGkRa4I_MLQy1l4OEd8cq5tOSa3tdZywUzscdD0", shared: true },
} as const satisfies Record<string, Tracker>;

export const KHG_SECTIONS: readonly KhgSection[] = [
  { slug: "capital-goods", label: "Capital goods purchase", no: "4.1", icon: "inbox", purchase: true, trackers: [T.vendorMaster] },
  { slug: "shed-layout", label: "Shed A/B/C layout", no: "3.1", icon: "layers", layout: true, trackers: [T.building, T.expansion], groups: [{ title: "CCV Line Building Tracker (civil, Sheds A, B, C)", key: "LAYOUT" }, { title: "Kharagpur Expansion – Capacity Enhancement Tracker (master)", key: "EXPANSION" }] },
  { slug: "cranes", label: "Cranes", no: "3.2", icon: "wrench", tabs: ["EOT Cranes"], trackers: [T.building, T.expansion], groups: [{ title: "Tracker activities that name a crane", key: "LAYOUT,EXPANSION~crane", activitiesOnly: true }] },
  { slug: "lintu-shed", label: "Lintu shed", no: "3.4", icon: "home", tabs: ["PEB Shed Vendors – Lean-to", "Civil Contractors – Kharagpur"], trackers: [T.expansion], groups: [{ title: "Lintu shed rows of the Expansion tracker (G3-01, G3-02, G4-02)", key: "LINTU" }, { title: "Expansion tracker activities that name the lean-to shed", key: "EXPANSION~lean-to", activitiesOnly: true }] },
  { slug: "land-filling", label: "Land filling and barricading", no: "3.5", icon: "file-text", tabs: ["Precast Boundary Wall Vendors", "Ready Drain Vendors"], trackers: [T.landfill, T.wall], landfill: true, groups: [{ title: "Land Filling and Landscaping Tracker", key: "LANDFILL" }] },
  { slug: "drum-cages", label: "Drum storage cages", no: "3.6", icon: "cylinder", trackers: [T.cages], cages: true, groups: [{ title: "Items raised in the cage meetings (MTG rows of Cage Work)", key: "CAGES" }] },
  { slug: "extruder-assembly", label: "Extruder assembly", no: "3.3", icon: "factory", tabs: ["Extruder Repair Vendors", "Extruder Screw Barrels", "Extruder Barrel Heaters"], engineers: true, trackers: [T.extruder], groups: [{ title: "CCV Line Extruder Assembly Tracker", key: "EXTRUDER" }] },
  { slug: "call-list", label: "Call list", no: "4.2", icon: "user-check", calls: true, trackers: [T.calls, T.vendorMaster] },
];

/** The table scope key for a section's vendor tabs ("" = every tab). */
export const tabsKey = (s: KhgSection) => (s.tabs ?? []).join("|");
