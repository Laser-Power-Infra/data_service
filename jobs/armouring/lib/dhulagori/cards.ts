// Poly Park card issue from the HT plan (Puja, 12-Dec-26: every Kharagpur card type duplicated for Poly Park, on the
// same templates, unchanged). The Kharagpur cards read a card issue (card_issues, card_plan, card5_not_planned,
// card5_to_confirm, frozen R2); this writes one in the dhulagori schema from planHt's output, so /dhulagori/cards and
// its PDF / ZIP render the Poly Park plan in the Kharagpur layout. Poly Park machines, sections and rates: the
// Kharagpur card rule format in prisma/data/polypark_cards_v5_rules.json. Nothing here changes a template.
import { createHash } from "node:crypto";
import type { PrismaClient } from "../generated/prisma/client.ts";
import { ddMonYy } from "../cards/calendar.ts";
import type { Feed, PlanRow } from "../cards/sheet.ts";
import type { Frozen } from "../cards/v5/data.ts";
import { r2FromFile, r2ToJson } from "../cards/v5/rules.ts";
import ppRules from "../../prisma/data/polypark_cards_v5_rules.json" with { type: "json" };
import { HOLD_TEXT, HT_RULES, STAGE_LABEL, type HtStage } from "./ht-rules.ts";
import type { HtInput, HtPlan, HtRow } from "./ht-plan.ts";

export const PP_R2 = r2FromFile(ppRules as unknown as Parameters<typeof r2FromFile>[0]);
const GROUP = new Map(PP_R2.machines.map((m) => [m.machine, m.grp]));

/** "3 CORE X 300 SQ. MM. AL/ARM - STRIP (XLPE) - 11 KV" → "3C×300 Al strip XLPE 11 kV", as the Kharagpur cards print a cable. */
export function shortCable(cable: string) {
  const c = /(\d+(?:\.\d+)?)\s*CORE/i.exec(cable)?.[1];
  const s = /(\d+(?:\.\d+)?)\s*SQ/i.exec(cable)?.[1];
  const kv = /(\d+(?:\.\d+)?)\s*KV/i.exec(cable)?.[1];
  const arm = /STRIP/i.test(cable) ? "strip" : /WIRE|ARM|ARD/i.test(cable) ? "wire" : "";
  return [c && s ? `${c}C×${s}` : cable, /AL/i.test(cable) ? `Al${arm ? ` ${arm}` : ""}` : arm, /XLPE/i.test(cable) ? "XLPE" : "", kv ? `${kv} kV` : ""].filter(Boolean).join(" ");
}

const JOB: Record<HtStage, string> = { CONDUCTOR: "HT conductor", INSULATION: "HT insulation", TAPING: "Taping", LAYING: "Laying", INNER: "Inner sheath", ARMOURING: "Armouring", FINISH: "Outer sheath" };
const CORE_STAGE = new Set<HtStage>(["CONDUCTOR", "INSULATION", "TAPING"]);

/** The feed of a row as the card's structured feed list. */
function feedsOf(r: HtRow): Feed[] {
  const [item, ...rest] = r.feed.split(" · ");
  if (r.feed === "Aluminium rod · store") return [{ item: "Aluminium Wire Rod", source: "RM_STORE" }];
  if (/· stock$/.test(r.feed) || /challan/.test(r.feed)) return [{ item, source: "STOCK" }];
  const machine = rest[0];
  return machine ? [{ item, source: /stock \+/.test(r.feed) ? "STOCK_MACHINE" : "MACHINE", fromMachine: machine.replace(/^stock \+ /, "") }] : [{ item, source: "STOCK" }];
}

/** Poly Park plan rows → card rows (job lines). Halt / run-change rows go to the issue's halts instead. */
export function cardRows(plan: HtPlan, input: HtInput): { rows: PlanRow[]; halts: { machine: string; day: string; note: string; detail: string }[] } {
  const mc = new Map(input.orders.map((o) => [o.prodOrder, o.mcNo ?? "–"]));
  const view = new Map(plan.orders.map((o) => [o.prodOrder, o]));
  const halts = plan.rows.filter((r) => r.prodOrder === "–").map((r) => ({ machine: r.machine, day: r.day, note: r.labels[0]?.startsWith("Halt") ? "Changeover halt" : "Run change", detail: `${r.cable} – ${r.labels.join(" · ")}` }));
  const rows = plan.rows
    .filter((r) => r.prodOrder !== "–")
    .map((r, i): PlanRow => {
      const o = view.get(r.prodOrder);
      const customer = r.party.split(" · ")[0] || "–";
      const cable = shortCable(r.cable);
      const job = `${JOB[r.stage]}${r.stage === "INSULATION" && o?.kv ? ` ${o.kv} kV` : ""}${r.stage === "ARMOURING" && o?.armour ? ` · ${o.armour}` : ""}`;
      return {
        version: "", rowNo: i + 1, day: r.day, process: r.stage === "ARMOURING" ? "Armouring" : r.stage === "LAYING" ? "Laying" : (GROUP.get(r.machine) ?? STAGE_LABEL[r.stage]),
        machine: r.machine, prodOrder: r.prodOrder, mc: mc.get(r.prodOrder.replace(/ \(part \d+\)$/, "")) ?? "–", partyCable: `${customer} · ${cable}`, lot: r.lotNo, qty: r.qty,
        unit: CORE_STAGE.has(r.stage) ? "core km" : "km",
        sizeCore: r.stage === "INNER" ? "INNER sheath" : r.stage === "FINISH" ? "OUTER sheath" : CORE_STAGE.has(r.stage) && o?.sqmm ? `${o.sqmm} sq mm – ${o.kv ?? "?"} kV core` : "–",
        material: r.stage === "ARMOURING" && o?.armour ? o.armour : "–", feed: r.feed, feedStatus: "ok", job,
        materials: [], timeUsed: r.share, customer, cable, jobSpec: job, change: r.labels.some((l) => /change/i.test(l)), feeds: feedsOf(r), labels: r.labels,
      };
    });
  return { rows, halts };
}

/** Not-planned rows of card 1 (card5_not_planned): per order, the stages left and the code why. */
export function notPlannedRows(plan: HtPlan) {
  const held = [...Map.groupBy(plan.held, (h) => h.prodOrder)].map(([po, hs]) => {
    const own = hs.find((h) => h.code !== "–") ?? hs[0];
    return { customer: hs[0].party.split(" · ")[0] || "–", orders: `${po} ${hs.map((h) => STAGE_LABEL[h.stage].toLowerCase()).join(", ")}`, lot: hs[0].lotNo, reasonCode: own.code === "–" ? null : own.code, crQty: null, sfgQty: null };
  });
  const not = plan.notPlanned.map((n) => ({ customer: "–", orders: n.prodOrder, lot: n.lotNo ?? "–", reasonCode: n.code, crQty: null, sfgQty: null }));
  return [...held, ...not];
}

/** To-confirm rows of the cards (card5_to_confirm): the MD's K points, the plan's own holds. Men per shift: the cards ask per machine. */
export function toConfirmRows(plan: HtPlan) {
  const out: { machine: string; orderRef: string; field: string; valueUsed: string; who: string }[] = HT_RULES.toConfirm.map(([code, text]) => ({ machine: "–", orderRef: code, field: String(text), valueUsed: "to confirm", who: "MD" }));
  for (const [code, hs] of Map.groupBy(plan.held.filter((h) => /^(Q|B6)/.test(h.code) && !h.text.startsWith("Waits for")), (h) => h.code))
    out.push({ machine: [...new Set(hs.map((h) => STAGE_LABEL[h.stage]))].join(" · "), orderRef: [...new Set(hs.map((h) => h.prodOrder))].join(", "), field: HOLD_TEXT[code]?.split(":")[0] ?? code, valueUsed: "not planned", who: "MD" });
  return out.map((t, i) => ({ seq: i + 1, ...t }));
}

/** The machine with the most planned machine-days: the card's slowest step. */
const bottleneckOf = (rows: PlanRow[]) => [...Map.groupBy(rows, (r) => r.machine)].map(([m, rs]) => [m, rs.reduce((s, r) => s + (r.timeUsed ?? 0), 0)] as const).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

type Db = Pick<PrismaClient, "cardIssue" | "$transaction">;

/**
 * Writes the Poly Park plan as a new card issue (next Rev of the day). Returns null when the plan is the same as the
 * newest issue's (fingerprint), so repeated runs make no new versions.
 */
export async function storePpCardIssue(db: Db, plan: HtPlan, input: HtInput, by: string, club: string | null, force = false) {
  const { rows, halts } = cardRows(plan, input);
  if (!rows.length) throw new Error("The Poly Park plan has no job lines: no cards made");
  const fingerprint = createHash("sha256").update(JSON.stringify([ppRules, toConfirmRows(plan), plan.d0, rows.map((r) => [r.day, r.machine, r.prodOrder, r.qty, r.labels]), halts])).digest("hex").slice(0, 32);
  const last = await db.cardIssue.findFirst({ orderBy: { id: "desc" }, select: { id: true, fingerprint: true } });
  if (!force && last?.fingerprint === fingerprint) return null; // the scheduled sync makes no copy of an unchanged plan
  const day = (s: string) => new Date(`${s}T00:00:00Z`);
  const periodEnd = rows.reduce((m, r) => (r.day > m ? r.day : m), rows[0].day);
  const frozen: Frozen = {
    r2: r2ToJson(PP_R2),
    men: PP_R2.machines.map((m) => [m.machine, null]),
    readAt: { sfg: plan.pulledAt, club, men: null, bom: plan.pulledAt },
  };
  return db.$transaction(
    async (tx) => {
      const sameDay = await tx.cardIssue.aggregate({ where: { issueDate: day(plan.d0) }, _max: { rev: true } });
      const rev = (sameDay._max.rev ?? 0) + 1;
      const cardNo = ((await tx.cardIssue.aggregate({ _max: { cardNo: true } }))._max.cardNo ?? 0) + 1;
      const issue = await tx.cardIssue.create({
        data: {
          version: `${ddMonYy(plan.d0)} / Rev ${rev}`, issueDate: day(plan.d0), rev, d0: day(plan.d0), periodEnd: day(periodEnd), cardNo, cardName: "Poly Park HT",
          s8PulledAt: plan.pulledAt, prevIssueId: last?.id ?? null, fingerprint, review: true, issuedBy: by, bottleneck: bottleneckOf(rows), halts, checks: undefined,
          issueNote: `Poly Park HT plan (${HT_RULES.ruleset} v${HT_RULES.version}, ${HT_RULES.date}): the MD-approved lots only, ${plan.lots.filter((l) => l.startsWith("PL")).join(", ") || "–"}.`,
          labourProblem: "Poly Park labour roster is not in the app yet – men per machine to confirm.",
          drumProblem: "Poly Park drum requirement is not built yet – it comes with the drum indent work (ERP stock of both locations).",
          frozen: JSON.parse(JSON.stringify(frozen)),
        },
      });
      await tx.cardPlan.createMany({ data: rows.map(({ version: _v, ...r }) => ({ ...r, issueId: issue.id, day: day(r.day), materials: [], feeds: JSON.parse(JSON.stringify(r.feeds ?? [])), labels: r.labels ?? [] })) }); // eslint-disable-line @typescript-eslint/no-unused-vars
      const np = notPlannedRows(plan);
      if (np.length) await tx.card5NotPlanned.createMany({ data: np.map((n, seq) => ({ issueId: issue.id, seq, ...n })) });
      await tx.card5ToConfirm.createMany({ data: toConfirmRows(plan).map((t) => ({ issueId: issue.id, ...t })) });
      return { id: issue.id, version: issue.version, rows: rows.length };
    },
    { timeout: 60_000, maxWait: 20_000 },
  );
}
