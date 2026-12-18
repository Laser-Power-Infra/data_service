// Bill follow-up stages and the two write rules (docs/distribution-projects: 02 Business Workflow step 6, 03 Developer
// Guide DP-A-06 / DP-A-07; MD mail 14-Dec-26). Pure; no database, so the browser forms use it too.

/** The stages as in the Power BI today, in order. Open point 3 of the Project Context: the list is to be confirmed. */
export const STAGES = ["Followup Yet To Do", "Submitted to client", "Verified L1", "Verified L2", "Verified L3", "Tech dept HQ", "Verified & forwarded", "Sent to Accounts", "Released"] as const;
export type Stage = (typeof STAGES)[number];
export const isStage = (s: string): s is Stage => (STAGES as readonly string[]).includes(s);

export const MODES = ["visit", "call", "mail", "letter"] as const;
export type Mode = (typeof MODES)[number];
export const isMode = (s: string): s is Mode => (MODES as readonly string[]).includes(s);

/** The stages a bill at `from` may be moved to: stay, or one step forward (DP-A-06); the MD may set any. */
export const nextStages = (from: Stage, md: boolean): Stage[] => (md ? [...STAGES] : STAGES.slice(STAGES.indexOf(from), STAGES.indexOf(from) + 2));

/** DP-A-06: a stage moves only forward, one step at a time, unless the MD moves it. Null = allowed, else why not. */
export function checkMove(from: Stage, to: Stage, md: boolean): string | null {
  if (md || to === from) return null;
  const step = STAGES.indexOf(to) - STAGES.indexOf(from);
  if (step === 1) return null;
  return step < 0 ? "A stage moves only forward (DP-A-06). Only the MD can move a bill back." : `One step at a time (DP-A-06): the next stage is "${STAGES[STAGES.indexOf(from) + 1]}". Only the MD can skip stages.`;
}

export type ContactForm = { contactPerson: string; mode: string; note: string; stageTo: string; nextAction: string; nextDate: string };

/** DP-A-07: a stage moves only with a follow-up log entry – so every entry needs what was said. Null = fine, else why not. */
export function checkContact(f: ContactForm, from: Stage, md: boolean): string | null {
  if (!isMode(f.mode)) return "Choose how the contact was made: visit, call, mail or letter.";
  if (!f.note.trim()) return "Write what was said: a stage cannot move without a follow-up entry (DP-A-07).";
  if (!isStage(f.stageTo)) return "Choose the stage.";
  if (f.nextDate && !/^\d{4}-\d{2}-\d{2}$/.test(f.nextDate)) return "Give the next date as a date.";
  return checkMove(from, f.stageTo, md);
}

/** Who may log a contact and move the stage of a bill (guide section 6): the MD; the bill's follow-up owner; the HOD of its project. */
export const mayFollow = (u: { id: string; md: boolean; follow: boolean }, bill: { ownerUserId: string | null; hodUserId: string | null }) =>
  u.md || (u.follow && (bill.ownerUserId === u.id || bill.hodUserId === u.id));
