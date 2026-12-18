// Weekly consolidated mail of drum production-entry flags (Puja, 12-Dec-26) to the MD and Sambhu (settings.flagMailTo):
// drums entered at one plant with their flanges issued at the other, drums entered without their flanges issued (or a
// drum BOM that is not 2 per drum, e.g. LOMBU MD0100080), drums assembled without a production entry, and drum codes
// with no flange in the drum BOM (wrong BOM, Sambhu to confirm). Each mail covers the days since the last one (the first
// one: the financial year so far), up to yesterday. Sent through the app's n8n mail webhook; never more than once in 6 days.
import type { CheckRow, Unmapped } from "./production.ts";
import { PLANT_NAME, type DpPlant } from "./settings.ts";

export const FLAG_MAIL_LAST = "dp_flag_mail_last";
export const FY_START = "2026-04-01";

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const dmy = (d: string) => `${Number(d.slice(8, 10))}-${MON[Number(d.slice(5, 7)) - 1]}-${d.slice(2, 4)}`;
const n = (x: number) => String(Math.round(x * 100) / 100);
const other = (p: DpPlant): DpPlant => (p === "kgp" ? "dhulagori" : "kgp");

export type FlagMail = { subject: string; body: string; count: number };

/** The mail for the days from..to (inclusive) from the check rows and wrong-BOM drums of both plants. Pure. */
export function flagMail(rows: CheckRow[], unmapped: Unmapped[], from: string, to: string): FlagMail {
  const inWeek = rows.filter((r) => r.day >= from && r.day <= to);
  const sec: string[] = [];
  let count = 0;
  // 1. Entered at the other plant: one line per day and flange, from the plant where the drums were entered.
  const cross = inWeek.filter((r) => r.status === "Entered at the other plant" && r.withoutEntry < 0);
  if (cross.length) {
    count += cross.length;
    const drums = cross.reduce((a, r) => a - r.withoutEntry, 0);
    sec.push(
      `Drums entered at one plant, flanges issued at the other (${cross.length} day lines, ${n(drums)} drums)\n` +
        cross.map((r) => `- ${dmy(r.day)} · ${r.flangeName} · ${n(-r.withoutEntry)} drums entered at ${PLANT_NAME[r.plant]} (${r.drumCodes || "–"}); their flanges were issued at ${PLANT_NAME[other(r.plant)]}`).join("\n"),
    );
  }
  // 2. Drums entered without their flanges issued (or the drum BOM is not that many flanges per drum).
  const noFlange = inWeek.filter((r) => r.status === "Flanges not issued");
  if (noFlange.length) {
    count += noFlange.length;
    sec.push(
      `Drums entered without their flanges issued – or the drum BOM is not ${noFlange[0].perDrum} flanges per drum (${noFlange.length} lines; Sambhu to confirm)\n` +
        noFlange.map((r) => `- ${dmy(r.day)} · ${PLANT_NAME[r.plant]} · ${r.flangeName} · ${n(r.drums)} drums entered (${r.drumCodes || "–"}), ${n(r.flangesIssued)} flanges issued at ${r.perDrum} per drum = ${n(-r.withoutEntry)} drums short of flanges`).join("\n"),
    );
  }
  // 3. Drums assembled without a production entry.
  const noEntry = inWeek.filter((r) => r.status === "Production entry missing");
  if (noEntry.length) {
    count += noEntry.length;
    sec.push(
      `Drums assembled without a production entry (${noEntry.length} lines)\n` +
        noEntry.map((r) => `- ${dmy(r.day)} · ${PLANT_NAME[r.plant]} · ${r.flangeName} · ${n(r.flangesIssued)} flanges issued = ${n(r.byFlanges)} drums, ${n(r.drums)} entered → ${n(r.withoutEntry)} drums with no production entry`).join("\n"),
    );
  }
  // 4. Wrong BOM: drum codes made in the period whose flange the drum BOM does not give.
  const wrong = unmapped.filter((u) => u.last >= from && u.first <= to);
  if (wrong.length) {
    count += wrong.length;
    sec.push(
      `Wrong BOM – drum codes with no flange in the drum BOM (Sambhu to confirm the BOM)\n` +
        wrong.map((u) => `- ${PLANT_NAME[u.plant]} · ${u.code} ${u.name} · ${n(u.drums)} drums entered this year · ${u.suggestedName ? `ERP flange issues point to ${u.suggestedName}` : "no flange found in the ERP issues"}`).join("\n"),
    );
  }
  const period = `${dmy(from)} to ${dmy(to)}`;
  return {
    count,
    subject: `Drum production entries to check – ${period}`,
    body: [
      "Dear Sir, Dear Sambhu,",
      `Drum production entries flagged for ${period} (both plants), from the ERP stock movements (drum production receipts against the flanges issued to drum assembly, matched by flange):`,
      ...sec.map((s, i) => `${i + 1}. ${s}`),
      "The same lists are in the armouring dashboard under Drum purchase → Production entry.",
      "Regards,\nArmouring dashboard (automatic weekly mail)\nLaser Power & Infra Limited",
    ].join("\n\n"),
  };
}

/** Builds and, when due and something is flagged, sends the weekly mail; `dryRun` only returns it (preview). */
export async function sendFlagMail({ today, dryRun = false }: { today: string; dryRun?: boolean }) {
  const { dbFor } = await import("../db.ts");
  const { loadProductionCheck } = await import("./production.ts");
  const { dpSettings } = await import("./data.ts");
  const db = dbFor("kgp");
  const last = ((await db.setting.findUnique({ where: { key: FLAG_MAIL_LAST } }))?.value as { to?: string; sentAt?: string } | null) ?? null;
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const from = last?.to ? new Date(Date.parse(`${last.to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : FY_START;
  if (from > yesterday) return { sent: false, reason: "nothing new since the last mail" };
  if (!dryRun && last?.sentAt && Date.now() - Date.parse(last.sentAt) < 6 * 86_400_000) return { sent: false, reason: `last mail ${last.sentAt.slice(0, 10)}: weekly only` };
  const [k, p] = await Promise.all([loadProductionCheck("kgp"), loadProductionCheck("dhulagori")]);
  const mail = flagMail([...k.rows, ...p.rows], [...k.unmapped, ...p.unmapped], from, yesterday);
  const s = await dpSettings();
  if (dryRun) return { sent: false, reason: "preview", to: s.flagMailTo, ...mail };
  if (!s.flagMailTo.length) return { sent: false, reason: "no recipients in the settings" };
  let messageId: string | null = null;
  if (mail.count) {
    const { sendMail } = await import("../tender/price-move.ts");
    messageId = await sendMail({ to: s.flagMailTo.join(", "), cc: "", subject: mail.subject, body: mail.body, ref: `drum-flags-${yesterday}` });
  }
  const value = { from, to: yesterday, sentAt: new Date().toISOString(), count: mail.count, messageId };
  await db.setting.upsert({ where: { key: FLAG_MAIL_LAST }, create: { key: FLAG_MAIL_LAST, value, updatedBy: "weekly drum mail" }, update: { value, updatedBy: "weekly drum mail" } });
  await db.dpChange.create({ data: { by: "weekly drum mail", tbl: "flag_mail", key: yesterday, field: mail.count ? "sent" : "nothing flagged", oldValue: last?.to ?? null, newValue: `${mail.count} lines to ${s.flagMailTo.join(", ")}` } });
  return { sent: mail.count > 0, reason: mail.count ? "sent" : "nothing flagged", count: mail.count, from, to: yesterday };
}
