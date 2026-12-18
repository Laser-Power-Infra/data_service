// WhatsApp to transporters, through the app's own route (lib/tender/notify.ts), behind a switch the admin and the developers
// set on /logistics/auction (user, 17-Dec-26): off = nothing is sent, test = only the test number, on = every transporter.
import { randomUUID } from "node:crypto";
import { db } from "../db.ts";
import { withNotifier } from "../tender/notify.ts";
import { audit } from "./core.ts";
import { cleanMobile, FreightError } from "./rules.ts";

export interface Message { mobile: string; text: string }
export const MODES = ["off", "test", "on"] as const;
export interface WhatsApp { mode: (typeof MODES)[number]; test: string }

const KEY = "freight_whatsapp";
export const TEST_TRANSPORTER = "TEST TRANSPORTER";
export const bidLink = () => `${(process.env.FREIGHT_APP_URL || "https://armouring-dashboard-v1.vercel.app").replace(/\/$/, "")}/transporter`;

/** The switch as saved; never saved or unreadable = off. */
export async function whatsapp(): Promise<WhatsApp> {
  try {
    const v = JSON.parse((await db.appSetting.findUnique({ where: { key: KEY } }))?.value ?? "{}") as Partial<WhatsApp>;
    return { mode: MODES.find((m) => m === v.mode) ?? "off", test: cleanMobile(v.test ?? "") ?? "" };
  } catch (e) {
    console.error("[freight whatsapp]", e);
    return { mode: "off", test: "" };
  }
}
export const allowed = (w: WhatsApp, mobile: string) => w.mode === "on" || (w.mode === "test" && w.test !== "" && w.test === mobile);

/** Saves the switch. The test number gets a transporter of its own, so it can sign in on /transporter and give rates. */
export async function saveWhatsapp(input: { mode: WhatsApp["mode"]; test: string }, actor: string) {
  const test = cleanMobile(input.test) ?? "";
  if (input.test.trim() && !test) throw new FreightError(400, "Write the test number in 10 digits.");
  if (input.mode === "test" && !test) throw new FreightError(400, "Write the test number first.");
  await db.$transaction(async (tx) => {
    if (test) {
      const owner = await tx.fdContact.findUnique({ where: { mobile: test }, include: { transporter: true } });
      if (owner?.active && owner.transporter.name !== TEST_TRANSPORTER) throw new FreightError(409, `${test} belongs to ${owner.transporter.name}. Use a number that is not a transporter's.`);
      const t = await tx.fdTransporter.upsert({ where: { name: TEST_TRANSPORTER }, create: { name: TEST_TRANSPORTER, remarks: "Our own number, for testing" }, update: { active: true } });
      const old = { transporterId: t.id, mobile: { not: test } };
      await tx.fdSession.deleteMany({ where: { contact: old } });
      await tx.fdContact.updateMany({ where: old, data: { active: false } });
      await tx.fdContact.upsert({ where: { mobile: test }, create: { mobile: test, name: "Test", transporterId: t.id }, update: { active: true, transporterId: t.id } });
    }
    const value = JSON.stringify({ mode: input.mode, test });
    await tx.appSetting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });
    await audit(tx, actor, "WHATSAPP_SWITCH", "", `${input.mode}${test ? `, test number ${test}` : ""}`);
  });
}

/**
 * Sends what the switch lets through. Never throws: an auction does not wait for WhatsApp; what could not be sent is written in
 * the History tab. `secret`: the text is kept out of the WhatsApp log (login codes).
 */
export async function sendMessages(messages: Message[], secret = false): Promise<{ sent: number; error: string }> {
  const w = messages.length ? await whatsapp() : null;
  const list = w ? messages.filter((m) => allowed(w, m.mobile)) : [];
  if (!list.length) return { sent: 0, error: "" };
  let sent = 0, error = "";
  try {
    await withNotifier(
      async (publish) => {
        for (const m of list)
          if (await publish({ id: randomUUID(), version: 1, notification_platform: "whatsapp", type: "whatsapp_text", recipient: { to: `91${m.mobile}` }, text: m.text })) sent++;
      },
      { log: !secret },
    );
  } catch (e) {
    console.error("[freight whatsapp]", e instanceof Error ? e.message : e);
    error = "WhatsApp could not be reached";
  }
  if (sent < list.length) {
    error ||= "WhatsApp did not take every message";
    await audit(db, "system", "WHATSAPP_FAILED", "", `${error}: ${sent} of ${list.length} sent`).catch(() => {});
  }
  return { sent, error };
}

/** One message to the test number, as an invitation looks. */
export async function sendTest(actor: string) {
  const w = await whatsapp();
  if (w.mode === "off") throw new FreightError(409, "WhatsApp is off. Choose Test number only or On, and save.");
  if (!w.test) throw new FreightError(400, "Write the test number first.");
  const { sent, error } = await sendMessages([{ mobile: w.test, text: `*Laser Group Freight Auction*\nThis is a test message. Transporters give their rate here: ${bidLink()}` }]);
  if (!sent) throw new FreightError(502, `${error || "The message was not sent"}. Nothing went out.`);
  await audit(db, actor, "WHATSAPP_TEST", "", w.test);
  return w.test;
}
