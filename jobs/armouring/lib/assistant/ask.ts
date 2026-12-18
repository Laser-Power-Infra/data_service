// One question to the in-app assistant, start to end: match, role scope, a fixed read-only query, the log row.
// Read only by design: this file imports no write helper (lots, rules, cards); the one write is the assistant_log row.
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { firstPage } from "@/lib/access/pages";
import { cachedCards5, cachedDrums, cachedIssues, clubData } from "@/lib/cached";
import type { Issue } from "@/lib/cards/data";
import { istTime } from "@/lib/cards/sources";
import { CHECKS } from "@/lib/cards/v5/checks";
import { istStamp } from "@/lib/cards/v5/data";
import { buildModel } from "@/lib/cards/v5/model";
import { failed, isStock, lotChecks, suggestLots } from "@/lib/club/insight";
import { plantToday } from "@/lib/club/load";
import { canAsk, findMachine, findOrder, findRuleCode, matchQuestion, type QuestionDef } from "./match";
import { pendingApproval } from "@/lib/mcp/sections";
import { QUESTIONS, resolveMachine, roleOf, STALE_HOURS, STALE_WARNING } from "./questions";

type Cell = string | number;
export type Answer = {
  title: string;
  /** Issued card view (frozen figures of one card), current status (live data) or the rule list. */
  view: "issued" | "live" | "rule";
  /** "Card No. 3 (03-Dec-26 / Rev 1), data as of 02-Dec-26 10:02 IST" or "Live as of …". */
  asOf: string;
  warn: string | null;
  columns: string[];
  rows: Cell[][];
  note?: string;
};
export type Reply = { reply: string } | { answer: Answer };
export type AskInput = { text?: string; id?: string; path: string; search: string; source: "text" | "voice" | "button"; lang?: string };
export type Asker = { id: string; role: string; machine: string | null };

const MAX_ROWS = 50;
const yes = (b: boolean) => (b ? "✓" : "✗");

/** Issued card label, and the 18-hour warning when the card was built from SFG data that old (concept §2). */
function issuedStamp(issue: Issue) {
  const pulled = issue.s8PulledAt ? istTime(issue.s8PulledAt) : null;
  const name = `${issue.cardNo ? `Card No. ${issue.cardNo}` : "Card"} (${issue.version})`;
  return {
    asOf: `${name}, data as of ${pulled ? `${istStamp(pulled)} IST` : "unknown"}`,
    warn: !pulled || issue.loadedAt.getTime() - pulled.getTime() > STALE_HOURS * 3_600_000 ? STALE_WARNING : null,
  };
}

/** Live label: the last good SFG read, and the warning when it is older than 18 hours now. */
async function liveStamp() {
  const run = await db.syncRun.findFirst({ where: { ok: true, source: { in: ["SFG clone", "S8"] } }, orderBy: { at: "desc" }, select: { at: true } });
  return {
    asOf: `Live as of ${run ? `${istStamp(run.at)} IST` : "unknown"}`,
    warn: !run || Date.now() - run.at.getTime() > STALE_HOURS * 3_600_000 ? STALE_WARNING : null,
  };
}

const cut = (rows: Cell[][]) => ({ rows: rows.slice(0, MAX_ROWS), note: rows.length > MAX_ROWS ? `First ${MAX_ROWS} of ${rows.length}.` : rows.length ? undefined : "Nothing to show." });

type Ctx = { q: QuestionDef; issue: Issue; machine: string; order: string; text: string };

async function run({ q, issue, machine, order, text }: Ctx): Promise<Reply> {
  const issued = async (title: string, columns: string[], rows: Cell[][]): Promise<Reply> => ({ answer: { title, view: "issued", ...issuedStamp(issue), columns, ...cut(rows) } });
  const live = async (title: string, columns: string[], rows: Cell[][]): Promise<Reply> => ({ answer: { title, view: "live", ...(await liveStamp()), columns, ...cut(rows) } });
  const card = async () => {
    const d = await cachedCards5("kgp", issue.id);
    if (!d) throw new Error(`Card ${issue.version} has no data.`);
    return d;
  };

  switch (q.id) {
    case "lots_waiting": {
      const { views } = await clubData("kgp");
      return live("Lots waiting for the MD's approval", ["Lot", "What is clubbed", "Total km", "Left km"], views.filter(pendingApproval).map((v) => [v.lotNo, v.whatClubbed ?? "", v.totalKm, v.leftKm]));
    }
    case "not_planned": {
      const d = await card();
      return issued("Orders not planned and why", ["Customer", "Orders", "Lot", "Reason"], d.notPlanned.map((n) => [n.customer, n.orders, n.lot, (n.reasonCode && d.r2.reasons.get(n.reasonCode)) || n.reasonCode || ""]));
    }
    case "bottleneck": {
      const m = buildModel(await card());
      return issued("Bottleneck machine and finish date", ["Bottleneck", "Last planned day"], [[m.bottleneck ?? "none", m.periodEnd]]);
    }
    case "low_load": {
      const m = buildModel(await card());
      return issued("Machines with no load or low load", ["Machine", "Section", "Working days", "Load"], m.machines.filter((x) => x.load === "LOW" || x.load === "NO_WORK").map((x) => [x.name, x.section, x.workingDays, x.loadLabel]));
    }
    case "feed_missing": {
      const d = await card();
      return issued("Jobs with feed missing", ["Day", "Machine", "Order", "Party", "Qty", "Feed"], d.jobs.filter((j) => j.feedStatus === "wait" || j.feedStatus === "drum").map((j) => [j.day, j.machine, j.prodOrder, j.customer ?? j.partyCable, `${j.qty} ${j.unit}`, j.feed]));
    }
    case "changed_since": {
      const rows = await db.sfgInputChange.findMany({ where: { seenAt: { gt: issue.loadedAt } }, orderBy: { seenAt: "desc" }, take: MAX_ROWS + 1 });
      return live(`SFG changes since ${issue.cardNo ? `Card No. ${issue.cardNo}` : issue.version}`, ["SFG line", "Done (old → new)", "PD (old → new)", "By", "SFG time"], rows.map((r) => [r.lineId, `${r.oldDone ?? "–"} → ${r.newDone ?? "–"}`, `${r.oldPd ?? "–"} → ${r.newPd ?? "–"}`, r.updatedBy ?? "", r.updatedAt ?? ""]));
    }
    case "left_to_make": {
      const { views } = await clubData("kgp");
      return live("Left to make now, by lot", ["Lot", "State", "Left km", "Done %", "Expected finish"], views.filter((v) => v.state !== "DONE").map((v) => [v.lotNo, v.state, v.leftKm, v.pctDone, v.finish ?? "not known"]));
    }
    case "orders_no_lot": {
      const { orders, profiles } = await clubData("kgp");
      const open = orders.filter((o) => !o.lotNo && !o.onHold && o.pendingFrom !== "Done" && !isStock(o));
      return live("Orders waiting with no lot", ["Order", "Party", "Cable", "km", "Pending from"], open.map((o) => [o.prodOrder, o.party ?? "", o.cable ?? "", profiles.get(o.prodOrder)?.km ?? "", profiles.get(o.prodOrder)?.pending ?? ""]));
    }
    case "lot_check": {
      const d = await clubData("kgp");
      const o = d.orders.find((x) => x.prodOrder === order);
      const p = d.profiles.get(order);
      if (!o || !p) return { reply: `No order ${order} in Club & Run.` };
      if (o.lotNo) {
        const members = d.orders.filter((x) => x.lotNo === o.lotNo && x.prodOrder !== order && !isStock(x)).map((x) => d.profiles.get(x.prodOrder)!);
        const running = d.views.find((v) => v.lotNo === o.lotNo)?.state === "RUNNING";
        return live(`Lot check: ${order} in ${o.lotNo}`, ["Rule", "Check", "Order", "Lot", "OK"], lotChecks(p, members, running).map((c) => [c.code, c.label, c.order, c.lot, yes(c.ok)]));
      }
      const sug = suggestLots(p, d.views, d.orders, d.profiles, d.etas, 2);
      return live(`Lot check: ${order} (in no lot) against the best lots`, ["Lot", "Fits", "Failed checks", "FG ready"], sug.map((s) => [s.lotNo, yes(s.fits), failed(s.checks).map((c) => c.code).join(", ") || "none", s.fgReady ?? "not known"]));
    }
    case "drum_shortage": {
      const { need } = await cachedDrums("kgp", issue.id);
      return issued("Drum need and shortage", ["Used on", "Order", "Party / cable", "Drum size", "Needed", "From stock", "To assemble", "Late"], need.filter((n) => n.toAssemble > 0 || n.late).map((n) => [n.usedOn, n.prodOrder, n.partyCable, n.drumSize, n.drumsNeeded, n.fromStock, n.toAssemble, n.late ? "late" : ""]));
    }
    case "machine_today":
    case "machine_next": {
      const today = plantToday();
      const jobs = (await card()).jobs.filter((j) => j.machine === machine && j.qty > 0);
      const pick = q.id === "machine_today" ? jobs.filter((j) => j.day === today) : jobs.filter((j) => j.day > today).slice(0, 5);
      return issued(q.id === "machine_today" ? `${machine}: jobs today (${today})` : `${machine}: next jobs`, ["Day", "Order", "Party", "Qty", "Job", "Feed"], pick.map((j) => [j.day, j.prodOrder, j.customer ?? j.partyCable, `${j.qty} ${j.unit}`, j.job, j.feed]));
    }
    case "machine_men": {
      const men = (await card()).men[machine];
      return issued(`${machine}: men per shift`, ["Machine", "Men per shift"], [[machine, men ?? "to confirm"]]);
    }
    case "inspection_checks": {
      const variant = (await card()).r2.machines.find((m) => m.machine === machine)?.inspection;
      if (!variant || !CHECKS[variant]) return { reply: `${machine} has no inspection card.` };
      return issued(`${machine}: inspection (${variant})`, ["Check", "Record"], CHECKS[variant].map((c) => (c.length === 1 ? [c[0].toUpperCase(), ""] : [c[0], c[1] === "m" ? machine : Array.isArray(c[1]) ? c[1].join(" / ") : "write"])));
    }
    case "rule_lookup": {
      const code = findRuleCode(text);
      const where = code ? { code } : machine ? { OR: [{ rule: { contains: machine, mode: "insensitive" as const } }, { topic: { contains: machine, mode: "insensitive" as const } }] } : null;
      if (!where) return { reply: "Say the rule number (for example KGP-M-01) or a machine name." };
      const rules = await db.mdRules.findMany({ where: { ...where, newRuleId: null, deletedAt: null }, orderBy: { code: "asc" }, include: { _count: { select: { oldRules: true } } } });
      if (!rules.length) return { reply: code ? `No rule ${code} in force.` : `No rule names ${machine}.` };
      // The MD's wording as given; the assistant never rewords it (concept §3.1).
      return { answer: { title: code ? `Rule ${code}` : `Rules that name ${machine}`, view: "rule", asOf: "MD's rules in force", warn: null, columns: ["Rule", "Topic", "MD's wording", "Given on", "Earlier versions"], ...cut(rules.map((r) => [r.code ?? "", r.topic, r.rule, istStamp(r.givenOn).slice(0, 9), r._count.oldRules])) } };
    }
  }
  return { reply: "This question has no answer yet." };
}

/** The LLM's quick_question tool: one fixed question, held to the asker's role and (operators, inspectors) own machine. */
export async function quickAnswer(id: string, about: { machine?: string; order?: string; rule_code?: string; issue_id?: number }, who: Asker): Promise<Reply> {
  const role = roleOf(who.role);
  const q = QUESTIONS.find((x) => x.id === id);
  if (!q) return { reply: `No question ${id}.` };
  if (!canAsk(q, role)) return { reply: "Not available for this user's role." };
  let machine = about.machine ?? "";
  if (q.needs === "machine") {
    const r = resolveMachine(role, who.machine, about.machine ?? null, null);
    if ("reply" in r) return r;
    machine = r.machine;
  }
  if (q.needs === "order" && !about.order) return { reply: "Give the order number." };
  const issues = await cachedIssues("kgp");
  const issue = issues.find((i) => i.id === about.issue_id) ?? issues[0];
  if (!issue) return { reply: "No production card has been made yet." };
  return run({ q, issue, machine, order: about.order?.toUpperCase() ?? "", text: about.rule_code ?? "" });
}

/** The signed-in user as the assistant needs them; role and machine are read fresh, as auth.ts reads the role. */
export async function asker(): Promise<Asker | null> {
  const user = (await auth())?.user;
  // A login without any page (a new account before a developer grants one) gets no assistant: it reads the plant's data.
  const id = user && firstPage(user) ? user.id : null;
  return id ? db.user.findUnique({ where: { id }, select: { id: true, role: true, machine: true } }) : null;
}

/** The questions the user's role may ask, for the quick-question buttons. */
export const questionsFor = (role: string) => QUESTIONS.filter((q) => canAsk(q, roleOf(role))).map(({ id, label }) => ({ id, label }));

export async function ask(input: AskInput, user: Asker): Promise<Reply> {
  const role = roleOf(user.role);
  const text = (input.text ?? "").slice(0, 500);
  const params = new URLSearchParams(input.search);
  const allowed = QUESTIONS.filter((q) => canAsk(q, role));
  const q = input.id ? (allowed.find((x) => x.id === input.id) ?? null) : matchQuestion(text, allowed);
  const issues = await cachedIssues("kgp");
  const issue = issues.find((i) => String(i.id) === params.get("issue")) ?? issues[0];
  const machines = (await db.c5Machine.findMany({ select: { machine: true } })).map((m) => m.machine);
  const pageMachine = machines.find((m) => m === params.get("machine")) ?? null;
  const named = findMachine(text, machines);

  const log = (matched: string | null, view: Answer["view"] | null, machine: string | null) =>
    db.assistantLog.create({ data: { userId: user.id, role, path: input.path.slice(0, 300), issueId: issue?.id ?? null, machine, question: text || input.id || "", matched, view, source: input.source, lang: input.lang ?? null } });

  if (!q) {
    const other = matchQuestion(text, QUESTIONS);
    if (other && !input.id) {
      await log(`no-role:${other.id}`, null, named);
      return { reply: "Not available for your role." };
    }
    await log(null, null, named); // unanswered: the MD's ask-admin list
    return { reply: "I could not answer that. Your question has been sent to the admin." };
  }
  if (!issue && q.id !== "rule_lookup") return { reply: "No production card has been made yet." };

  let machine = "";
  if (q.needs === "machine") {
    const r = resolveMachine(role, user.machine, named, pageMachine);
    if ("reply" in r) return r;
    machine = r.machine;
  }
  if (q.needs === "rule") machine = named ?? "";
  const order = findOrder(text) ?? "";
  if (q.needs === "order" && !order) return { reply: "Say the order number, for example P726Y-00267." };

  const res = await run({ q, issue, machine, order, text });
  await log(q.id, "answer" in res ? res.answer.view : null, machine || null);
  return res;
}
