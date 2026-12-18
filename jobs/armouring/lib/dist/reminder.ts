// The owners' morning list (02 Business Workflow, "Every morning: each owner gets a list of their bills due for
// follow-up today"; guide phase P1 "daily reminder"; MD mail 14-Dec-26). A bill is due when its next date is today or
// past, or when nobody has started (Followup Yet To Do). Built here; sent by POST /api/jobs/dist-reminder only while the
// setting below is switched on by a person (off until then), through the app's n8n mail webhook, and logged.
// shortcut: mail to the owner's login address only; the WhatsApp route (guide section 7) is "to confirm", add it when it is.
import { Prisma } from "../generated/prisma/client.ts";
import { rupees } from "../sales/offer-plan.ts";
import type { DistDb } from "./store.ts";

export const REMINDER_SETTING = "dist_reminder";
export const reminderOn = (value: unknown) => !!value && typeof value === "object" && (value as { enabled?: unknown }).enabled === true;

export type DueBill = { ownerUserId: string; email: string; name: string | null; billNo: string; project: string; balance: number; stage: string; nextDate: string | null; daysOpen: number };
export type Reminder = { ownerUserId: string; to: string; subject: string; body: string; bills: number };

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dmy = (d: string) => `${Number(d.slice(8, 10))}-${MON[Number(d.slice(5, 7)) - 1]}-${d.slice(2, 4)}`;

/** Open bills with an owner that are due on `today` (yyyy-mm-dd, India), oldest first. */
export const dueBills = (db: DistDb, today: string) =>
  db.$queryRaw<DueBill[]>(Prisma.sql`
    SELECT b.owner_user_id AS "ownerUserId", u.email, u.name, b.bill_no AS "billNo", p.name AS project, b.balance::float8 AS balance, b.followup_stage AS stage,
           to_char(b.next_action_date, 'YYYY-MM-DD') AS "nextDate", (${today}::date - b.bill_date)::int AS "daysOpen"
    FROM dist_bill b JOIN dist_project p ON p.id = b.project_id JOIN users u ON u.id = b.owner_user_id
    WHERE b.balance > 0 AND (b.next_action_date <= ${today}::date OR b.followup_stage = 'Followup Yet To Do')
    ORDER BY b.bill_date, b.bill_no`);

/** One mail per owner. Pure. */
export function reminders(due: DueBill[], today: string): Reminder[] {
  return [...Map.groupBy(due, (d) => d.ownerUserId)].map(([ownerUserId, bills]) => ({
    ownerUserId,
    to: bills[0].email,
    bills: bills.length,
    subject: `Project bills to follow up today – ${dmy(today)} (${bills.length} ${bills.length === 1 ? "bill" : "bills"})`,
    body: [
      `Dear ${bills[0].name ?? bills[0].email},`,
      `These project bills are with you for follow-up today, oldest first:`,
      bills.map((b) => `- ${b.billNo} · ${b.project} · balance ${rupees(b.balance)} · ${b.stage} · ${b.nextDate ? `next date ${dmy(b.nextDate)}` : "no next date"} · ${b.daysOpen} days open`).join("\n"),
      "After each contact, open the bill in the Businessflow Dashboard (Distribution projects → Bill follow-up), write what was said and set the next date.",
      "Regards,\nBusinessflow Dashboard (automatic daily mail)\nLaser Power & Infra Limited",
    ].join("\n\n"),
  }));
}
