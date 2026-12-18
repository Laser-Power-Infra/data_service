// Read tools, one per section of the app (Club & Run views, each production card, labour and drum cards), so the MCP
// client and the in-app assistant read exactly what each screen shows, worked out by the same code the pages use.
// Read only. Not found is returned as { error } (the client shows it), not thrown.
import { z } from "zod";
import type { PrismaClient } from "../generated/prisma/client.ts";
import { getDrums, getIssues, getLabour } from "../cards/data.ts";
import { drumAssemblyCard, drumRequirementCard } from "../cards/drums.ts";
import { labourCard } from "../cards/labour.ts";
import { getCards5, istStamp } from "../cards/v5/data.ts";
import { buildModel } from "../cards/v5/model.ts";
import { machineCards } from "../cards/v5/no2.ts";
import { CARDS5, renderCard5 } from "../cards/v5/render.ts";
import { CLUB_UNAPPROVED } from "../club/club.ts";
import { daysBetween, isStock, lateness, lotChecks, newLotDate, suggestLots, trafficJam, type Profile } from "../club/insight.ts";
import { loadClub, prevEtas, type ClubData } from "../club/load.ts";

function read<S extends z.ZodType>(description: string, input: S, run: (args: z.infer<S>, db: PrismaClient) => Promise<unknown>) {
  // The MCP route and the assistant both hand in the full Prisma client.
  return { description, input, run: (args: unknown, db: unknown) => run(input.parse(args), db as PrismaClient) };
}

const issueArg = z.int().positive().optional().describe("Card issue id (list_card_versions); default the latest card");
const limit = z.int().min(1).max(500).default(100);

/** A card's HTML as plain text: one table row per line, cells split by " | ". */
export function htmlText(html: string) {
  const ent: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", middot: "·", rarr: "→", times: "×" };
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<br\s*\/?>|<\/(tr|p|div|li|h[1-6]|section|header|footer|table|caption)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (m, e: string) =>
      e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : +e.slice(1)) : (ent[e.toLowerCase()] ?? m),
    )
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\| ?\n/g, "\n")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

async function club(db: PrismaClient) {
  const data = await loadClub(db);
  const [prev, run] = await Promise.all([
    prevEtas(db, data.today),
    db.syncRun.findFirst({ where: { ok: true, source: { in: ["SFG clone", "S8"] } }, orderBy: { at: "desc" }, select: { at: true } }),
  ]);
  // When the live data was last read from SFG, in plant time, and whether it is too old to issue from (18 h).
  const dataAsOf = run ? `${istStamp(run.at)} IST` : "unknown";
  const stale = !run || Date.now() - run.at.getTime() > 18 * 3_600_000;
  return { ...data, prev, dataAsOf, stale };
}

/** One order as the Orders and Expected delivery views show it. */
function orderRow(d: ClubData & { prev: Map<string, string | null> }, o: ClubData["orders"][number]) {
  const p = d.profiles.get(o.prodOrder);
  const e = d.etas.get(o.prodOrder);
  const was = d.prev.get(o.prodOrder);
  const fg = e?.fgReady ?? null;
  return {
    prod_order: o.prodOrder,
    party: o.party,
    cable: o.cable,
    lot: o.lotNo,
    run_order_in_lot: o.runOrderInLot,
    supply_from: o.supplyFrom,
    on_hold: o.onHold,
    urgent: o.urgent,
    remarks: o.remarks,
    customer_date: day(o.customerDate),
    promised_on: day(o.promisedOn),
    added_at: o.addedAt?.toISOString() ?? null,
    product: p?.product,
    category: p?.category,
    conductor: p ? `${p.conductorSize ?? "?"} sq mm ${p.conductorType ?? ""}`.trim() : null,
    insulation: p?.insulation,
    armour: p?.armoured ? (p.armour ?? "not in BOM") : "none",
    km: p?.km,
    left_km: p?.leftKm,
    conductor_started: p?.conductorStarted,
    pending_from: p?.pending,
    stages: p?.stages,
    conductor_end: e?.conductorEnd ?? null,
    armouring_end: e?.armouringEnd ?? null,
    fg_ready: fg,
    fg_estimated: e?.estimated ?? null,
    fg_note: e?.note ?? null,
    fg_moved_days_since_yesterday: fg && was ? daysBetween(was, fg) : null,
    late_vs_customer_days: lateness(fg, day(o.customerDate)).days,
  };
}

const state = (d: ClubData, o: ClubData["orders"][number]) =>
  o.lotNo ? "in_lot" : o.onHold ? "held" : isStock(o) ? "stock" : d.profiles.get(o.prodOrder)?.pending === "Done" ? "done" : "waiting";

/** Not approved by the MD and still has km to make (shared with the assistant's fixed question). */
export const pendingApproval = (v: { approved: boolean; leftKm: number; state: string }) => !v.approved && v.leftKm > 0 && v.state !== "DONE";

export const SECTION_TOOLS = {
  club_overview: read(
    "Club & Run main page: today, the card version it uses, the stat tiles and every lot in run order with its state (RUNNING, NEXT, QUEUED, WAITING, DONE, DRAFT), why, km total and left, % done, expected finish, MD approval and sent to plant.",
    z.object({}),
    async (_a, db) => {
      const d = await club(db);
      const open = d.orders.filter((o) => state(d, o) === "waiting");
      return {
        today: d.today,
        data_as_of: d.dataAsOf,
        ...(d.stale ? { warning: "Data older than 18 h - review only, not for issue" } : {}),
        card_version: d.issue?.version ?? null,
        orders: d.orders.length,
        waiting_for_md: open.length,
        held: d.orders.filter((o) => o.onHold && !o.lotNo).length,
        // Pending approval = not approved by the MD and still has km to make. An unapproved lot with nothing left is not pending.
        pending_md_approval: d.views.filter(pendingApproval).map((v) => ({ lot: v.lotNo, what_clubbed: v.whatClubbed, total_km: v.totalKm, left_km: v.leftKm })),
        lots: d.views.map((v) => ({ ...v, stages: undefined, pending_md_approval: pendingApproval(v) })),
      };
    },
  ),
  club_lot: read(
    "One Club & Run lot in full: its state, stage progress (made / ordered per stage with start and end on the cards, stage running today), and each order in it with balances, FG date and the lot checks that fail.",
    z.object({ lot_no: z.string().trim().min(1).max(40) }),
    async (a, db) => {
      const d = await club(db);
      const v = d.views.find((x) => x.lotNo.toLowerCase() === a.lot_no.toLowerCase());
      if (!v) return { error: `No lot ${a.lot_no}. Lots: ${d.views.map((x) => x.lotNo).join(", ")}` };
      const orders = d.orders.filter((o) => o.lotNo === v.lotNo).sort((x, y) => (x.runOrderInLot ?? 99) - (y.runOrderInLot ?? 99));
      const lot = orders.map((o) => d.profiles.get(o.prodOrder)).filter((p): p is Profile => !!p);
      return {
        today: d.today,
        data_as_of: d.dataAsOf,
        ...(d.stale ? { warning: "Data older than 18 h - review only, not for issue" } : {}),
        lot: v,
        orders: orders.map((o) => ({
          ...orderRow(d, o),
          failed_checks: lotChecks(d.profiles.get(o.prodOrder)!, lot, v.state === "RUNNING").filter((c) => !c.ok).map((c) => `${c.code} ${c.label}${c.blocking ? "" : " (shown, not blocking)"}`),
        })),
      };
    },
  ),
  club_orders: read(
    "Club & Run orders with their stage balances (from SFG), lot, supply from, hold, customer date and expected FG date (and how far it moved since yesterday). Filter by lot, order, party, state or whether conductor has started.",
    z.object({
      lot_no: z.string().trim().max(40).optional(),
      prod_order: z.string().trim().max(20).optional().describe("Full order or its last digits"),
      party: z.string().trim().max(80).optional().describe("Part of the party name"),
      state: z.enum(["in_lot", "waiting", "held", "stock", "done"]).optional().describe("waiting = in no lot, waiting for the MD"),
      conductor_started: z.boolean().optional(),
      limit,
    }),
    async (a, db) => {
      const d = await club(db);
      const rows = d.orders.filter(
        (o) =>
          (!a.lot_no || o.lotNo?.toLowerCase() === a.lot_no.toLowerCase()) &&
          (!a.prod_order || o.prodOrder.toUpperCase().endsWith(a.prod_order.toUpperCase())) &&
          (!a.party || (o.party ?? "").toLowerCase().includes(a.party.toLowerCase())) &&
          (!a.state || state(d, o) === a.state) &&
          // "Conductor not started" means work still to start: finished orders (nothing left) are left out.
          (a.conductor_started === undefined || (d.profiles.get(o.prodOrder)?.conductorStarted === a.conductor_started && (a.conductor_started || state(d, o) !== "done"))),
      );
      return { today: d.today,
        data_as_of: d.dataAsOf,
        ...(d.stale ? { warning: "Data older than 18 h - review only, not for issue" } : {}), total: rows.length, orders: rows.slice(0, a.limit).map((o) => orderRow(d, o)) };
    },
  ),
  club_delivery_plan: read(
    "Club & Run expected delivery plan: one line per order in a lot, in run order, with FG ready date (last outer-sheath day on the cards; beyond them estimated at ~7 km a day on Armouring 5), how far it moved since yesterday and lateness against the customer date.",
    z.object({ limit }),
    async (a, db) => {
      const d = await club(db);
      const run = new Map(d.views.map((v) => [v.lotNo, v.runOrder]));
      const rows = d.orders.filter((o) => o.lotNo).sort((x, y) => (run.get(x.lotNo!) ?? 999) - (run.get(y.lotNo!) ?? 999) || (x.runOrderInLot ?? 99) - (y.runOrderInLot ?? 99));
      return {
        today: d.today,
        data_as_of: d.dataAsOf,
        ...(d.stale ? { warning: "Data older than 18 h - review only, not for issue" } : {}),
        card_version: d.issue?.version ?? null,
        total: rows.length,
        orders: rows.slice(0, a.limit).map((o) => {
          const r = orderRow(d, o);
          return { prod_order: r.prod_order, party: r.party, lot: r.lot, left_km: r.left_km, customer_date: r.customer_date, fg_ready: r.fg_ready, fg_estimated: r.fg_estimated, fg_moved_days_since_yesterday: r.fg_moved_days_since_yesterday, late_vs_customer_days: r.late_vs_customer_days };
        }),
      };
    },
  ),
  club_timeline: read(
    "Club & Run machine timeline: the jobs on the production cards by machine and day, each with its lot, order, qty and feed. Filter by machine, lot, order or day range.",
    z.object({
      machine: z.string().trim().max(60).optional().describe("Part of the machine name, e.g. Armouring 5"),
      lot_no: z.string().trim().max(40).optional(),
      prod_order: z.string().trim().max(20).optional(),
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
      limit: z.int().min(1).max(500).default(200),
    }),
    async (a, db) => {
      const d = await club(db);
      const rows = d.plan.filter(
        (r) =>
          r.qty > 0 &&
          (!a.machine || r.machine.toLowerCase().includes(a.machine.toLowerCase())) &&
          (!a.lot_no || r.lot.toLowerCase() === a.lot_no.toLowerCase()) &&
          (!a.prod_order || r.prodOrder.toUpperCase().endsWith(a.prod_order.toUpperCase())) &&
          (!a.from || r.day >= a.from) &&
          (!a.to || r.day <= a.to),
      );
      return {
        today: d.today,
        data_as_of: d.dataAsOf,
        ...(d.stale ? { warning: "Data older than 18 h - review only, not for issue" } : {}),
        card_version: d.issue?.version ?? null,
        total: rows.length,
        jobs: rows.slice(0, a.limit).map((r) => ({ day: r.day, machine: r.machine, process: r.process, lot: r.lot, prod_order: r.prodOrder, qty: r.qty, unit: r.unit, size_core: r.sizeCore, feed: r.feed, feed_status: r.feedStatus })),
      };
    },
  ),
  club_new_orders: read(
    "Club & Run New orders page: orders waiting for the MD's decision with the lots proposed for each (checks, FG date, how much later lots move), a new-lot date, stock of the item, small-order and traffic-jam notes; plus ERP approval pending, held, and done-with-no-lot orders.",
    z.object({ prod_order: z.string().trim().max(20).optional().describe("Only this order (full or last digits)") }),
    async (a, db) => {
      const d = await club(db);
      const [unapprovedSetting, finishLines, stockCount] = await Promise.all([
        db.setting.findUnique({ where: { key: CLUB_UNAPPROVED } }),
        db.kgpOrderLine.findMany({ where: { stage: "FINISH" }, select: { prodOrder: true, sfgCode: true } }),
        db.stock.count(),
      ]);
      const inbox = d.orders.filter((o) => state(d, o) === "waiting" && (!a.prod_order || o.prodOrder.toUpperCase().endsWith(a.prod_order.toUpperCase())));
      const codes = [...new Set(finishLines.filter((l) => inbox.some((o) => o.prodOrder === l.prodOrder)).map((l) => l.sfgCode))];
      const stock = stockCount && codes.length ? await db.stock.findMany({ where: { itemCode: { in: codes } } }) : [];
      return {
        today: d.today,
        data_as_of: d.dataAsOf,
        ...(d.stale ? { warning: "Data older than 18 h - review only, not for issue" } : {}),
        waiting_for_md: inbox.map((o) => {
          const p = d.profiles.get(o.prodOrder)!;
          const mine = new Set(finishLines.filter((l) => l.prodOrder === o.prodOrder).map((l) => l.sfgCode));
          return {
            ...orderRow(d, o),
            small_order: p.km <= 2 ? "Give from dead stock or buy from the market instead? (CR-F-36)" : null,
            stock: stockCount ? stock.filter((s) => mine.has(s.itemCode)).map((s) => ({ qty_km: s.qty, batch: s.batch, godown: s.godown, dead: s.isDead })) : "stock list not connected",
            proposals: suggestLots(p, d.views, d.orders, d.profiles, d.etas).map((s) => ({
              lot: s.lotNo,
              all_checks_pass: s.fits,
              failed_checks: s.checks.filter((c) => !c.ok).map((c) => `${c.code} ${c.label}${c.blocking ? "" : " (not blocking)"}`),
              fg_ready: s.fgReady,
              later_lots_move_days: s.laterDelayDays,
              later: s.later,
            })),
            new_lot_fg_ready: newLotDate(p, d.views, d.today),
            traffic_jam: p.product === "Cable" ? trafficJam(d.lines, p.leftKm || p.km).map((j) => j.text) : "not on the cable line",
          };
        }),
        erp_approval_pending: a.prod_order ? undefined : ((unapprovedSetting?.value ?? []) as unknown[]),
        held: a.prod_order ? undefined : d.orders.filter((o) => o.onHold && !o.lotNo).map((o) => orderRow(d, o)),
        done_no_lot: a.prod_order ? undefined : d.orders.filter((o) => state(d, o) === "done").map((o) => ({ prod_order: o.prodOrder, party: o.party, cable: o.cable })),
      };
    },
  ),

  list_card_versions: read("The stored versions of the production cards (newest first): issue id, version, Card No., day 0, period end, bottleneck machine, when the data was read.", z.object({ limit: z.int().min(1).max(50).default(10) }), async (a, db) =>
    (await getIssues(db)).slice(0, a.limit).map((i) => ({ issue_id: i.id, version: i.version, card_no: i.cardNo, day_0: i.d0, period_end: i.periodEnd, bottleneck: i.bottleneck, data_read_at: i.s8PulledAt, made_at: i.loadedAt.toISOString(), note: i.issueNote })),
  ),
  production_card: read(
    `One production card as the Production cards page shows it, as text (one table row per line). card: ${CARDS5.map((c) => `${c.no} ${c.label}`).join(", ")}. For cards 4 to 8, view "section" (section-head card, default), "machine" (one machine's card: give machine) or "insp" (inspection card).`,
    z.object({
      card: z.int().min(1).max(8),
      view: z.enum(["section", "machine", "insp"]).default("section"),
      machine: z.string().trim().max(60).optional(),
      issue_id: issueArg,
    }),
    async (a, db) => {
      const issues = await getIssues(db);
      const issue = issues.find((i) => i.id === a.issue_id) ?? issues[0];
      if (!issue) return { error: "No production card has been made yet." };
      const data = await getCards5(db, issue.id);
      if (!data) return { error: `No card issue ${a.issue_id}.` };
      const machines = a.card >= 4 ? machineCards(buildModel(data), a.card).map((m) => m.name) : [];
      if (a.view === "machine") {
        const name = machines.find((m) => m.toLowerCase() === (a.machine ?? "").toLowerCase()) ?? machines.find((m) => m.toLowerCase().includes((a.machine ?? "").toLowerCase()));
        if (!a.machine || !name) return { error: `Give a machine of card ${a.card}: ${machines.join(", ") || "none"}` };
        a.machine = name;
      }
      return {
        version: issue.version,
        card_no: issue.cardNo,
        card: `${a.card} ${CARDS5[a.card - 1].label}`,
        machines_with_a_card: machines,
        text: htmlText(renderCard5(data, a.card, a.view === "section" ? null : a.view, a.machine ?? null)),
      };
    },
  ),
  labour_card: read(
    "The labour card (men per machine and shift, and spare men) for a card version, as the Labour card page works it out.",
    z.object({ issue_id: issueArg }),
    async (a, db) => {
      const issues = await getIssues(db);
      const issue = issues.find((i) => i.id === a.issue_id) ?? issues[0];
      if (!issue) return { error: "No production card has been made yet." };
      const { labour, spare } = await getLabour(db, issue.id);
      return { version: issue.version, card_no: issue.cardNo, day_0: issue.d0, labour_problem: issue.labourProblem, card: labourCard(labour, spare, issue.d0) };
    },
  ),
  drum_requirement_card: read(
    "The finished-goods drum requirement card: drums needed per order and size, from stock or to assemble, for a card version, as the Drum requirement page works it out.",
    z.object({ issue_id: issueArg }),
    async (a, db) => {
      const issues = await getIssues(db);
      const issue = issues.find((i) => i.id === a.issue_id) ?? issues[0];
      if (!issue) return { error: "No production card has been made yet." };
      const { need, stock } = await getDrums(db, issue.id);
      return { version: issue.version, card_no: issue.cardNo, day_0: issue.d0, drum_problem: issue.drumProblem, card: drumRequirementCard(need, stock, issue.d0) };
    },
  ),
  drum_assembly_card: read(
    "The drum assembly card: drums to assemble by size and day, and flange shortages, for a card version, as the Drum assembly page works it out.",
    z.object({ issue_id: issueArg }),
    async (a, db) => {
      const issues = await getIssues(db);
      const issue = issues.find((i) => i.id === a.issue_id) ?? issues[0];
      if (!issue) return { error: "No production card has been made yet." };
      const { need, assembly, stock } = await getDrums(db, issue.id);
      return { version: issue.version, card_no: issue.cardNo, day_0: issue.d0, card: drumAssemblyCard(assembly, stock, issue.d0, need) };
    },
  ),
};

export const SECTION_TOOL_NAMES = Object.keys(SECTION_TOOLS) as (keyof typeof SECTION_TOOLS)[];
