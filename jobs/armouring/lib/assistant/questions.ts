// The assistant's quick questions per role (guided mode, concept v1 §3.1). Each one runs a fixed read-only query in
// lib/assistant/ask.ts; keys are what the matcher looks for in typed or spoken text (English, Hinglish, Hindi).
import type { QuestionDef, Role } from "./match.ts";

export const ROLES: Role[] = ["admin", "planner", "operator", "inspection", "plant", "viewer"];
const PLANNING: Role[] = ["admin", "planner"];

// Order matters on a tie: "not planned" must win over "planned", and "next" over the generic "job" / "काम" of today's jobs.
export const QUESTIONS: QuestionDef[] = [
  { id: "lots_waiting", label: "Lots waiting for my approval", roles: ["admin"], keys: ["approval", "approve", "lots waiting", "pending approval", "waiting for approval", "मंजूरी", "अप्रूवल", "approve karna"] },
  { id: "not_planned", label: "Orders not planned and why", roles: PLANNING, keys: ["not planned", "unplanned", "why not planned", "plan nahi", "प्लान नहीं", "योजना नहीं"] },
  { id: "bottleneck", label: "Bottleneck machine and finish date", roles: PLANNING, keys: ["bottleneck", "finish date", "slowest", "kab khatam", "finish kab", "बॉटलनेक", "कब खत्म"] },
  { id: "low_load", label: "Machines with no load or low load", roles: PLANNING, keys: ["low load", "no load", "no work", "less work", "kam kaam", "load kam", "कम काम", "काम नहीं", "लोड कम"] },
  { id: "feed_missing", label: "Jobs with feed missing", roles: PLANNING, keys: ["feed", "feed missing", "no feed", "waiting for feed", "feed nahi", "फीड"] },
  { id: "changed_since", label: "What changed since the last card", roles: PLANNING, keys: ["changed", "what changed", "changes", "since last card", "kya badla", "क्या बदला", "बदलाव"] },
  { id: "left_to_make", label: "What is left to make now (by lot)", roles: PLANNING, keys: ["left", "left to make", "balance", "remaining", "baki", "बाकी", "बचा"] },
  { id: "orders_no_lot", label: "Orders waiting with no lot", roles: PLANNING, keys: ["no lot", "without lot", "orders waiting", "new orders", "lot nahi", "बिना लॉट", "लॉट नहीं"] },
  { id: "lot_check", label: "Lot check for an order", roles: PLANNING, needs: "order", keys: ["lot check", "check", "checks", "fit", "लॉट चेक", "चेक"] },
  { id: "drum_shortage", label: "Drum need and flange shortage", roles: PLANNING, keys: ["drum", "drums", "flange", "drum shortage", "flange shortage", "ड्रम", "फ्लैंज"] },
  { id: "machine_next", label: "Next jobs on this machine", roles: "all", needs: "machine", keys: ["next", "next job", "agla", "baad mein", "अगला", "उसके बाद"] },
  { id: "machine_today", label: "Today's jobs on this machine", roles: "all", needs: "machine", keys: ["today", "aaj", "आज", "jobs", "job", "planned", "plan", "what is planned", "काम", "प्लान"] },
  { id: "machine_men", label: "Men per shift on this machine", roles: "all", needs: "machine", keys: ["men", "manpower", "workers", "per shift", "aadmi", "आदमी", "मजदूर", "लोग"] },
  { id: "inspection_checks", label: "What to inspect on this machine", roles: ["admin", "planner", "inspection"], needs: "machine", keys: ["inspect", "inspection", "checklist", "इंस्पेक्शन", "निरीक्षण", "जांच"] },
  { id: "rule_lookup", label: "Rule lookup (rule number or machine)", roles: "all", needs: "rule", keys: ["rule", "rules", "why", "niyam", "kyon", "kyu", "नियम", "क्यों"] },
];

/** Roles that see only their own machine (users.machine); every other role may ask about any machine. */
export const OWN_MACHINE_ONLY: Role[] = ["operator", "inspection"];

export const roleOf = (r: string | null | undefined): Role => (ROLES.includes(r as Role) ? (r as Role) : "viewer");

/**
 * The machine a machine question is about, or why it cannot be answered. Operators and inspectors get only their own
 * machine; everyone else the machine they named, else the one on the page they asked from.
 */
export function resolveMachine(role: Role, own: string | null, named: string | null, onPage: string | null): { machine: string } | { reply: string } {
  if (OWN_MACHINE_ONLY.includes(role)) {
    if (!own) return { reply: "No machine is set for your login. Ask the admin to set it." };
    if (named && named !== own) return { reply: `You can see only ${own}.` };
    return { machine: own };
  }
  const machine = named ?? onPage;
  return machine ? { machine } : { reply: "Which machine? Say its name, for example Extruder 52." };
}

export const STALE_HOURS = 18;
export const STALE_WARNING = "Data older than 18 h - review only, not for issue";
