// Transporters: the master, and their own sign-in on /transporter (mobile number and a one-time code; not the dashboard's users).
import { createHash, randomBytes, randomInt } from "node:crypto";
import { db } from "../db.ts";
import { audit, inTx } from "./core.ts";
import { cleanMobile, FreightError } from "./rules.ts";
import { allowed, sendMessages, whatsapp } from "./whatsapp.ts";

export const TP_COOKIE = "arm.transporter";
export const SESSION_DAYS = 7;
const CODE_MIN = 5, CODE_TRIES = 5, CODES_PER_15_MIN = 3;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");

export interface Tp { contactId: number; transporterId: number; transporter: string; mobile: string }
export interface TransporterInput { id?: number; name: string; trusted: boolean; active: boolean; routes: string; truckTypes: string; remarks: string; contacts: { name: string; mobile: string }[] }

/** Saves a transporter with its mobile numbers. A number left out is closed and signed out, never deleted: old bids point to it. */
export async function saveTransporter(input: TransporterInput, actor: string) {
  const name = input.name.replace(/\s+/g, " ").trim();
  const contacts = input.contacts.filter((c) => c.name.trim() || c.mobile.trim()).map((c) => {
    const mobile = cleanMobile(c.mobile);
    if (!mobile) throw new FreightError(400, `Mobile number is wrong: ${c.mobile || "(blank)"}`);
    return { name: c.name.trim(), mobile };
  });
  const keep = contacts.map((c) => c.mobile);
  if (new Set(keep).size !== keep.length) throw new FreightError(400, "The same mobile number is written twice.");
  return inTx(async (tx) => {
    const same = await tx.fdTransporter.findFirst({ where: { name: { equals: name, mode: "insensitive" }, NOT: { id: input.id ?? 0 } } });
    if (same) throw new FreightError(409, `${same.name} is already there.`);
    const data = { name, trusted: input.trusted, active: input.active, routes: input.routes.trim(), truckTypes: input.truckTypes.trim(), remarks: input.remarks.trim() };
    const t = input.id ? await tx.fdTransporter.update({ where: { id: input.id }, data }) : await tx.fdTransporter.create({ data });
    const taken = await tx.fdContact.findFirst({ where: { mobile: { in: keep }, active: true, NOT: { transporterId: t.id } }, include: { transporter: true } });
    if (taken) throw new FreightError(409, `${taken.mobile} belongs to ${taken.transporter.name}.`);
    const leftOut = { transporterId: t.id, mobile: { notIn: keep } };
    await tx.fdSession.deleteMany({ where: { contact: t.active ? leftOut : { transporterId: t.id } } });
    await tx.fdContact.updateMany({ where: leftOut, data: { active: false } });
    for (const c of contacts) await tx.fdContact.upsert({ where: { mobile: c.mobile }, create: { ...c, transporterId: t.id }, update: { name: c.name, transporterId: t.id, active: true } });
    await audit(tx, actor, input.id ? "TRANSPORTER_EDIT" : "TRANSPORTER_NEW", "", `${name}${input.trusted ? ", trusted" : ""}${input.active ? "" : ", closed"}`);
    return t.id;
  });
}

async function makeCode(contactId: number) {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.$transaction([
    db.fdLoginCode.updateMany({ where: { contactId, usedAt: null }, data: { usedAt: new Date() } }),
    db.fdLoginCode.create({ data: { contactId, codeHash: sha(`${contactId}:${code}`), expiresAt: new Date(Date.now() + CODE_MIN * 60_000) } }),
  ]);
  return code;
}
const bidder = (mobile: string) => db.fdContact.findFirst({ where: { mobile, active: true, transporter: { active: true } }, include: { transporter: true } });

/** Sends a login code. The caller always shows the same answer, so nobody can test which numbers are registered. */
export async function requestCode(rawMobile: string) {
  const mobile = cleanMobile(rawMobile);
  if (!mobile) throw new FreightError(400, "Write your 10-digit mobile number.");
  // While WhatsApp is closed a new code would only cancel the one staff have just read out.
  if (!allowed(await whatsapp(), mobile)) return;
  const c = await bidder(mobile);
  if (!c) return;
  const recent = await db.fdLoginCode.count({ where: { contactId: c.id, createdAt: { gt: new Date(Date.now() - 15 * 60_000) } } });
  if (recent >= CODES_PER_15_MIN) return;
  await sendMessages([{ mobile, text: `Laser Group Freight Auction login code: *${await makeCode(c.id)}*\nValid for ${CODE_MIN} minutes. Do not share it.` }], true);
}

/** Staff read a code out on the phone while WhatsApp is closed. */
export async function issueCode(contactId: number, actor: string) {
  const c = await db.fdContact.findUnique({ where: { id: contactId }, include: { transporter: true } });
  if (!c?.active || !c.transporter.active) throw new FreightError(404, "Contact not found.");
  const code = await makeCode(c.id);
  await audit(db, actor, "CODE_ISSUED", "", `${c.transporter.name} ${c.mobile}`);
  return { code, minutes: CODE_MIN };
}

/** Checks the code and opens a session; returns its token for the cookie. */
export async function transporterLogin(rawMobile: string, code: string) {
  const wrong = new FreightError(401, "The code is wrong or too old.");
  const mobile = cleanMobile(rawMobile);
  const c = mobile ? await bidder(mobile) : null;
  if (!c) throw wrong;
  const row = await db.fdLoginCode.findFirst({ where: { contactId: c.id, usedAt: null, expiresAt: { gt: new Date() } }, orderBy: { id: "desc" } });
  if (!row) throw wrong;
  // Count the try first, in one step, so many tries sent together cannot pass the limit.
  const tried = await db.fdLoginCode.updateMany({ where: { id: row.id, usedAt: null, attempts: { lt: CODE_TRIES } }, data: { attempts: { increment: 1 } } });
  if (!tried.count || row.codeHash !== sha(`${c.id}:${code.trim()}`)) throw wrong;
  const used = await db.fdLoginCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } });
  if (!used.count) throw wrong;
  const token = randomBytes(32).toString("base64url");
  await db.fdSession.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await db.fdSession.create({ data: { tokenHash: sha(token), contactId: c.id, expiresAt: new Date(Date.now() + SESSION_DAYS * 86400_000) } });
  await audit(db, c.transporter.name, "TRANSPORTER_LOGIN", "", c.mobile);
  return token;
}

export const endSession = (token: string) => db.fdSession.deleteMany({ where: { tokenHash: sha(token) } });

export async function transporterByToken(token: string | undefined): Promise<Tp | null> {
  if (!token) return null;
  const s = await db.fdSession.findUnique({ where: { tokenHash: sha(token) }, include: { contact: { include: { transporter: true } } } });
  const c = s?.contact;
  if (!s || s.expiresAt < new Date() || !c?.active || !c.transporter.active) return null;
  return { contactId: c.id, transporterId: c.transporterId, transporter: c.transporter.name, mobile: c.mobile };
}
