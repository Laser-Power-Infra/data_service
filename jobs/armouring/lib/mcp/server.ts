import { z } from "zod";
import { approveLot, changeClub, ORDER_STAGES } from "../club/club.ts";
import { buildCards } from "../cards/load.ts";
import { changeValue, editRules, latestRules, RulesError, setMachineOrders, setOrderDecision, setRunOrder } from "../cards/rules.ts";
import { Prisma, type PrismaClient } from "../generated/prisma/client.ts";
import { SECTION_TOOLS } from "./sections.ts";

// The MCP server: MD sir's rules (read and write) and the synced data (read only). JSON-RPC over one POST, no session, no streaming.
// shortcut: hand-written tools; move to @modelcontextprotocol/sdk when resources, prompts or streaming are needed.

/** Read-only data: MCP name -> Prisma model, what it holds, its columns. Users, settings and secrets are never listed. */
const DATA = {
  club_lots: { model: "kgpLot", about: "Club & Run sheet, Lots tab: each clubbed lot, run order, MD approval, balances", fields: Prisma.KgpLotScalarFieldEnum },
  club_orders: { model: "kgpOrder", about: "Club & Run sheet, Orders tab: each order, its lot, stage balances, remarks", fields: Prisma.KgpOrderScalarFieldEnum },
  club_changes: { model: "clubChange", about: "Log of every change to a Club & Run lot or order: who, when, old value, new value", fields: Prisma.ClubChangeScalarFieldEnum },
  sfg_order_lines: { model: "kgpOrderLine", about: "SFG dashboard: each order's semi-finished lines per stage, with net, done and balance qty", fields: Prisma.KgpOrderLineScalarFieldEnum },
  bom_lines: { model: "bomLine", about: "SFG dashboard: material per item (kg per km) for each SFG BOM", fields: Prisma.BomLineScalarFieldEnum },
  rm_stock: { model: "rmStock", about: "RM Control: raw material quantity for planning", fields: Prisma.RmStockScalarFieldEnum },
  machine_men: { model: "machineMen", about: "Machines to Run Daily: men per shift and must-run machines", fields: Prisma.MachineMenScalarFieldEnum },
  sync_runs: { model: "syncRun", about: "Log of each sheet read by the sync: source, tab, time, rows, ok", fields: Prisma.SyncRunScalarFieldEnum },
  card_issues: { model: "cardIssue", about: "Each stored version of the four KGP cards", fields: Prisma.CardIssueScalarFieldEnum },
  card_plan: { model: "cardPlan", about: "Card 1 production plan rows, per card issue", fields: Prisma.CardPlanScalarFieldEnum },
  card_labour: { model: "cardLabour", about: "Card 2 labour allocation rows, per card issue", fields: Prisma.CardLabourScalarFieldEnum },
  card_spare_men: { model: "cardSpareMen", about: "Card 2 spare men rows, per card issue", fields: Prisma.CardSpareMenScalarFieldEnum },
  card_drum_need: { model: "cardDrumNeed", about: "Card 3 finished goods drum requirement rows, per card issue", fields: Prisma.CardDrumNeedScalarFieldEnum },
  card_drum_assembly: { model: "cardDrumAssembly", about: "Card 4 drum assembly rows, per card issue", fields: Prisma.CardDrumAssemblyScalarFieldEnum },
  card_not_planned: { model: "cardNotPlanned", about: "Card 1 cover: orders not planned and why, per card issue", fields: Prisma.CardNotPlannedScalarFieldEnum },
  card_to_confirm: { model: "cardToConfirm", about: "Card 1 cover: values to confirm, per card issue", fields: Prisma.CardToConfirmScalarFieldEnum },
  card1_rules: { model: "card1Rules", about: "Every version of the MD's Card 1 rules: rules, who, why, when, values changed", fields: Prisma.Card1RulesScalarFieldEnum },
  card_drum_stock: { model: "cardDrumStock", about: "Card 4 drum stock by size, per card issue", fields: Prisma.CardDrumStockScalarFieldEnum },
} as const;
type DataName = keyof typeof DATA;

type Db = Pick<PrismaClient, "mdRules" | "setting" | "$transaction" | "card1Rules" | "kgpOrder" | "kgpOrderLine" | (typeof DATA)[DataName]["model"]>;
type Reader = { findMany: (a: object) => Promise<unknown[]>; count: (a: object) => Promise<number> };

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const INSTRUCTIONS =
  "Rules given by the MD for Kharagpur production (Club & Run logic). " +
  "Decide from `rule`, which is the MD's own wording, and from `details`, which holds its exact condition and what to do when it fails. " +
  "list_rules also returns `rulesets`, whose `how_to_read` explains how to read `details`. `summary` is only a short note for finding a rule. " +
  "A rule is never edited in place: update_rule stores the new wording and keeps the old one as replaced; delete_rule only marks a rule deleted. " +
  "Each screen has its own read tool that returns what that screen shows: club_overview, club_lot, club_orders, club_delivery_plan, club_timeline, club_new_orders, " +
  "list_card_versions, production_card, labour_card, drum_requirement_card, drum_assembly_card. Prefer them; list_data and read_data read the raw synced tables. " +
  "Only Club & Run planning fields can be changed (update_club_lot, update_club_order); every change is logged. " +
  "Club & Run is kept in the dashboard (no sheet): syncs only refresh SFG balances and add new orders. " +
  "Card 1 (machine production card) rules are read with list_card_rules and changed only on the MD's word with change_card_rule, " +
  "set_machine_run_order, set_order_decision and set_machine_orders; each change is a new version with the reason, old values kept. " +
  "Production cards are never made automatically: generate_cards makes a new version from the data at that moment, earlier versions kept.";

class ToolError extends Error {}

const code = z.string().trim().min(1).max(40);
const summary = z.string().trim().min(1).max(2000);
const id = z.int().positive();

/** Today in the business time zone, as YYYY-MM-DD. */
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: process.env.TZ_BUSINESS ?? "Asia/Kolkata" }).format(new Date());

type Row = { id: number; code: string | null; topic: string; rule: string; summary: string | null; details: unknown; givenOn: Date; newRuleId: number | null; deletedAt: Date | null };
const out = (r: Row) => ({
  id: r.id,
  code: r.code,
  topic: r.topic,
  rule: r.rule,
  summary: r.summary,
  details: r.details,
  given_on: r.givenOn.toISOString().slice(0, 10),
  status: r.deletedAt ? "deleted" : r.newRuleId ? "replaced" : "in force",
  replaced_by: r.newRuleId,
});

/** `by` is who called, for the change log: "MCP <admin's email>". */
function tool<S extends z.ZodType>(description: string, input: S, run: (args: z.infer<S>, db: Db, by: string) => Promise<unknown>) {
  return { description, input, run: (args: unknown, db: Db, by: string) => run(input.parse(args), db, by) };
}

/** In force: neither replaced nor deleted. */
const inForce = { newRuleId: null, deletedAt: null };

const topic = z.string().trim().min(1).max(100).describe("Short title of the rule");
const ruleText = z.string().trim().min(1).max(10000).describe("The MD's wording, as given");
const details = z.record(z.string(), z.unknown()).describe("Section, rule_type, condition, on_fail and the like, shaped as how_to_read in rulesets says");
const givenOn = z.iso.date().describe("Date the MD gave the rule, YYYY-MM-DD. Default: today");

export const TOOLS = {
  list_rules: tool(
    "List the MD's rules with their full text. Rules in force only, unless include_replaced or include_deleted is true.",
    z.object({
      code: code.optional().describe("Only the rule with this code, e.g. CR-B-04"),
      include_replaced: z.boolean().optional().describe("Also return old rules that a newer rule replaced"),
      include_deleted: z.boolean().optional().describe("Also return rules marked deleted"),
    }),
    async (a, db) => {
      const [rows, rulesets] = await Promise.all([
        db.mdRules.findMany({
          where: { ...(a.code ? { code: a.code } : {}), ...(a.include_replaced ? {} : { newRuleId: null }), ...(a.include_deleted ? {} : { deletedAt: null }) },
          orderBy: [{ code: "asc" }, { id: "asc" }],
        }),
        // One header per rules file loaded by scripts/seed-rules.ts.
        db.setting.findMany({ where: { key: { startsWith: "ruleset:" } } }),
      ]);
      return { rulesets: rulesets.map((s) => s.value), rules: rows.map(out) };
    },
  ),
  create_rule: tool(
    "Add a new rule given by the MD.",
    z.object({ topic, rule: ruleText, code: code.optional().describe("The rule's own number, e.g. CR-B-04"), summary: summary.optional(), details: details.optional(), given_on: givenOn.optional() }),
    async (a, db) =>
      out(
        await db.mdRules.create({
          data: { code: a.code, topic: a.topic, rule: a.rule, summary: a.summary, details: a.details as Prisma.InputJsonObject | undefined, givenOn: new Date(a.given_on ?? today()) },
        }),
      ),
  ),
  update_rule: tool(
    "Change a rule in force. The new version is stored as a new rule and the old one is kept, marked replaced. Fields left out are copied from the old rule.",
    z.object({
      id: id.describe("id of the rule in force to change"),
      topic: topic.optional(),
      rule: ruleText.optional(),
      code: code.optional().describe("The rule's own number. Default: the old rule's"),
      summary: summary.optional(),
      details: details.optional(),
      given_on: givenOn.optional(),
    }),
    (a, db) =>
      db.$transaction(async (tx) => {
        const old = await tx.mdRules.findFirst({ where: { id: a.id, ...inForce } });
        if (!old) throw new ToolError(`Rule ${a.id} does not exist, or was already replaced or deleted. Nothing was saved.`);
        const row = await tx.mdRules.create({
          data: {
            code: a.code ?? old.code,
            topic: a.topic ?? old.topic,
            rule: a.rule ?? old.rule,
            summary: a.summary ?? old.summary,
            details: (a.details ?? old.details ?? undefined) as Prisma.InputJsonObject | undefined,
            givenOn: new Date(a.given_on ?? today()),
          },
        });
        // One statement checks and marks, so two changes of the same rule cannot both win.
        const { count } = await tx.mdRules.updateMany({ where: { id: a.id, ...inForce }, data: { newRuleId: row.id } });
        if (count !== 1) throw new ToolError(`Rule ${a.id} was changed or deleted at the same time. Nothing was saved.`);
        return out(row);
      }),
  ),
  delete_rule: tool(
    "Delete a rule in force. Nothing is removed: the rule is kept with its wording, marked deleted, and is no longer in force.",
    z.object({ id: id.describe("id of the rule in force to delete") }),
    async (a, db) => {
      const { count } = await db.mdRules.updateMany({ where: { id: a.id, ...inForce }, data: { deletedAt: new Date() } });
      if (count !== 1) throw new ToolError(`Rule ${a.id} does not exist, or was already replaced or deleted.`);
      return { id: a.id, status: "deleted" };
    },
  ),
  save_summary: tool(
    "Save or rewrite the summary of one rule. The rule text is not changed.",
    z.object({ id, summary }),
    async (a, db) => {
      const { count } = await db.mdRules.updateMany({ where: { id: a.id }, data: { summary: a.summary } });
      if (count !== 1) throw new ToolError(`No rule with id ${a.id}.`);
      return { id: a.id, summary: a.summary };
    },
  ),
  // Club & Run planning fields, written to our tables only. Balances and calculated columns (CR-C-16) are not writable.
  update_club_lot: tool(
    "Change planning fields of one Club & Run lot. Logged. Until the cutover the next sync from the sheet overwrites it. " +
      "Run order is the MD's decision (rules CR-C-12, CR-E-34): change it only on his word. To approve a lot use approve_lot.",
    z.strictObject({
      lot_no: z.string().trim().min(1).max(40).describe("The lot to change, e.g. PL-001"),
      run_order: z.number().positive().optional().describe("Run order, 1 = first; a decimal runs between two lots, e.g. 25.1 after 25 (MD 08-Dec-26)"),
      sent_to_plant: z.boolean().optional(),
      status: z.string().trim().max(100).nullable().optional(),
      remarks: z.string().trim().max(2000).nullable().optional(),
      what_clubbed: z.string().trim().max(2000).nullable().optional().describe("What is clubbed in the lot"),
    }),
    async ({ lot_no, run_order, sent_to_plant, status, remarks, what_clubbed }, db, by) => {
      const data = { runOrder: run_order, sentToPlant: sent_to_plant, status, remarks, whatClubbed: what_clubbed };
      if (Object.values(data).every((v) => v === undefined)) throw new ToolError("Nothing to change: give at least one field.");
      if (!(await changeClub(db, by, "lot", lot_no, data))) throw new ToolError(`No lot ${lot_no} in Club & Run.`);
      return db.kgpLot.findUnique({ where: { lotNo: lot_no } });
    },
  ),
  // Approved by MD has its own tools, so approving is one clear step. Only admin accounts reach any tool (route.ts).
  approve_lot: tool(
    "Approve one Club & Run lot (Approved by MD = yes, status Draft -> Approved). The MD's decision (CR-C-13): only on his word. Logged with the admin's email.",
    z.strictObject({ lot_no: z.string().trim().min(1).max(40).describe("The lot to approve, e.g. PL-001") }),
    async ({ lot_no }, db, by) => setApproval(db, by, lot_no, true),
  ),
  unapprove_lot: tool(
    "Take back the MD's approval of one Club & Run lot (status back to Draft, Sent to plant cleared). Only on the MD's word. Logged with the admin's email.",
    z.strictObject({ lot_no: z.string().trim().min(1).max(40).describe("The lot to take back, e.g. PL-001") }),
    async ({ lot_no }, db, by) => setApproval(db, by, lot_no, false),
  ),
  update_club_order: tool(
    "Change planning fields of one Club & Run order. Logged. Until the cutover the next sync from the sheet overwrites it. " +
      "Lot No and Supply from are the MD's decision (rules CR-C-12, CR-C-14): change them only on his word.",
    z.strictObject({
      prod_order: z.string().trim().min(1).max(40).describe("The production order to change, e.g. P726Y-00235"),
      lot_no: z.string().trim().max(40).nullable().optional().describe("Lot to put the order in; null takes it out of its lot"),
      supply_from: z.string().trim().max(200).nullable().optional().describe("Manufacture / Dead stock / Old stock / Free stock"),
      remarks: z.string().trim().max(2000).nullable().optional(),
      run_order_in_lot: z.int().min(1).nullable().optional().describe("Order inside its lot, 1 = first"),
      on_hold: z.boolean().optional().describe("MD holds the order out of the new-order inbox"),
      urgent: z.boolean().optional().describe("MD marks the order urgent (CR-G-40)"),
      customer_date: z.iso.date().nullable().optional().describe("Customer's delivery date, YYYY-MM-DD"),
      md_complete: z.array(z.enum(ORDER_STAGES)).max(6).optional().describe("CR-B-08: stages the MD marked Complete; never planned even if SFG shows a small balance. Empty list clears. Kept across syncs."),
    }),
    async ({ prod_order, lot_no, supply_from, remarks, run_order_in_lot, on_hold, urgent, customer_date, md_complete }, db, by) => {
      const data = {
        lotNo: lot_no, supplyFrom: supply_from, remarks, runOrderInLot: run_order_in_lot, onHold: on_hold, urgent, mdComplete: md_complete,
        customerDate: customer_date === undefined ? undefined : customer_date === null ? null : new Date(customer_date),
      };
      if (Object.values(data).every((v) => v === undefined)) throw new ToolError("Nothing to change: give at least one field.");
      if (!(await changeClub(db, by, "order", prod_order, data))) throw new ToolError(`No order ${prod_order} in Club & Run.`);
      return db.kgpOrder.findUnique({ where: { prodOrder: prod_order } });
    },
  ),
  // Card 1 rules (guide v4): every change is a new version with who, when and why; old values are kept. Each value is
  // checked, and an unknown machine or order is refused.
  list_card_rules: tool(
    "List the MD's Card 1 (machine production card) rules in force: machines, routes, rates, run orders, limits, order decisions, Extruder 51 list. " +
      "Paths for change_card_rule are the dotted keys of `rules`, array items by index (e.g. acsr.2.rate, limits.horizonDays). Also returns the last changes.",
    z.object({ history: z.int().min(0).max(50).default(10).describe("How many past versions to list with their changes") }),
    async (a, db) => {
      const cur = await latestRules(db);
      const past = await db.card1Rules.findMany({ orderBy: { version: "desc" }, take: a.history, select: { version: true, by: true, why: true, at: true, changes: true } });
      return { version: cur.version, rules: cur.rules, history: past };
    },
  ),
  change_card_rule: tool(
    "Change one Card 1 rule value (a rate, a limit, a text) on the MD's word. The path must already exist; the new value is checked. Logged as a new version.",
    z.strictObject({ path: z.string().trim().min(1).max(200).describe("Dotted path from list_card_rules, e.g. conductorRoute.4.rate"), value: z.unknown().describe("New value, same type as the old one"), why: z.string().trim().min(1).max(1000).describe("Why the MD changed it") }),
    (a, db, by) => cardEdit(db, changeValue(a.path, a.value), by, a.why),
  ),
  set_machine_run_order: tool(
    "Set the run order on one machine on the MD's word. Skip 8 / Skip 10: reorder its ACSR orders; Sioplas 4 / MS-11: reorder the HT sequence; " +
      "any other machine: the orders it makes first (MD-first), in this order; an empty list clears it. Logged as a new version.",
    z.strictObject({ machine: z.string().trim().min(1).max(60), orders: z.array(z.string().trim().min(1).max(20)).max(50).describe("Production orders, in full or the last 3 digits"), why: z.string().trim().min(1).max(1000) }),
    (a, db, by) => cardEdit(db, setRunOrder(a.machine, a.orders), by, a.why),
  ),
  set_order_decision: tool(
    "Record the MD's decision on one order for Card 1: plan it or not (with the reason shown on the card), and optionally its conductor split " +
      "(e.g. first 30 core km IS, then Normal). Logged as a new version.",
    z.strictObject({
      prod_order: z.string().trim().min(1).max(20).describe("e.g. P726Y-00298"),
      plan: z.boolean(),
      reason: z.string().trim().min(1).max(500).describe("Shown on the card, e.g. MD 23-Nov: small quantity, check dead stock first"),
      conductor_split: z.array(z.strictObject({ tag: z.string().trim().min(1).max(20), firstCoreKm: z.number().positive().optional(), rest: z.boolean().optional() })).nullable().optional().describe("null removes the split"),
      why: z.string().trim().min(1).max(1000),
    }),
    (a, db, by) => cardEdit(db, setOrderDecision(a.prod_order, { plan: a.plan, reason: a.reason, conductorSplit: a.conductor_split }), by, a.why),
  ),
  set_machine_orders: tool(
    "Set the list of orders a machine takes on the MD's word: Extruder 51 (sheathing), Extruder 35 (insulation), or a conductor machine with one route (MS-14, Buncher 4). Logged as a new version.",
    z.strictObject({ machine: z.string().trim().min(1).max(60), orders: z.array(z.string().trim().min(1).max(20)).max(100).describe("Production orders, in full or the last 3 digits"), why: z.string().trim().min(1).max(1000) }),
    (a, db, by) => cardEdit(db, setMachineOrders(a.machine, a.orders), by, a.why),
  ),
  list_data: tool("List the read-only data tables: what each holds and its columns.", z.object({}), async () =>
    Object.entries(DATA).map(([table, d]) => ({ table, about: d.about, columns: Object.keys(d.fields) })),
  ),
  read_data: tool(
    "Read rows of one data table (read only). Filter by exact column values; page with limit and offset. Returns the matching rows and how many match in all.",
    z.object({
      table: z.enum(Object.keys(DATA) as [DataName, ...DataName[]]).describe("A table from list_data"),
      where: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional().describe("Column -> exact value. Dates as ISO time, e.g. 2026-11-23T00:00:00.000Z"),
      order_by: z.string().optional().describe("Column to sort by"),
      desc: z.boolean().optional().describe("Sort descending"),
      limit: z.int().min(1).max(1000).default(100),
      offset: z.int().min(0).default(0),
    }),
    async (a, db) => {
      const d = DATA[a.table];
      const cols = Object.keys(d.fields);
      // Only known columns reach Prisma: values are plain scalars, so no filter operator can be passed in.
      const bad = [...Object.keys(a.where ?? {}), ...(a.order_by ? [a.order_by] : [])].filter((c) => !cols.includes(c));
      if (bad.length) throw new ToolError(`${a.table} has no column ${bad.join(", ")}. Columns: ${cols.join(", ")}`);
      const t = db[d.model] as unknown as Reader;
      const where = a.where ?? {};
      const [rows, total] = await Promise.all([
        t.findMany({ where, ...(a.order_by ? { orderBy: { [a.order_by]: a.desc ? "desc" : "asc" } } : {}), take: a.limit, skip: a.offset }),
        t.count({ where }),
      ]);
      return { table: a.table, total, offset: a.offset, rows };
    },
  ),
  // One read tool per screen (lib/mcp/sections.ts).
  ...SECTION_TOOLS,
  generate_cards: tool(
    "Make a new version of the production cards now: syncs the sheets and SFG, plans from the data as it is at this moment and stores it as the next revision with the next Production Card No. Earlier versions stay as they were. Cards are never made automatically, only by this tool or the cards page button. Takes a minute or two.",
    z.object({ note: z.string().trim().max(500).optional().describe("Why this version is made, shown with it") }),
    async (a, db, by) => {
      // The MCP route hands in the full Prisma client; Db only narrows what the other tools touch.
      const r = await buildCards(db as unknown as PrismaClient, { note: a.note ?? "", by });
      return { version: r.version, card_no: r.cardNo, issue_id: r.issueId, day_0: r.d0, job_lines: r.jobLines, not_planned: r.notPlanned.length, labour_problem: r.labourProblem, drum_problem: r.drumProblem };
    },
  ),
};

async function cardEdit(db: Db, edit: Parameters<typeof editRules>[1], by: string, why: string) {
  try {
    const v = await editRules(db, edit, by, why);
    return { version: v.version, changes: v.changes, note: "Takes effect on the next card made (Regenerate)." };
  } catch (e) {
    if (e instanceof RulesError) throw new ToolError(e.message);
    throw e;
  }
}

async function setApproval(db: Db, by: string, lotNo: string, approve: boolean) {
  const why = await approveLot(db, by, lotNo, approve);
  if (why) throw new ToolError(why);
  return db.kgpLot.findUnique({ where: { lotNo } });
}

const text = (s: string, isError = false) => ({ content: [{ type: "text", text: s }], ...(isError ? { isError } : {}) });

async function callTool(params: { name?: string; arguments?: unknown }, db: Db, by: string) {
  const t = TOOLS[params.name as keyof typeof TOOLS];
  if (!t) return null;
  try {
    return text(JSON.stringify(await t.run(params.arguments ?? {}, db, by)));
  } catch (e) {
    if (e instanceof z.ZodError) return text(z.prettifyError(e), true);
    if (e instanceof ToolError) return text(e.message, true);
    console.error("mcp tool failed", params.name, e);
    return text("The database could not be reached, or a value did not fit its column. Try again.", true);
  }
}

/** One JSON-RPC message in, its reply out. null when the message needs no reply (a notification). */
export async function handleRpc(msg: unknown, db: Db, by = "MCP") {
  const m = (msg ?? {}) as { id?: string | number; method?: unknown; params?: Record<string, unknown> };
  const reply = (body: object): Record<string, unknown> => ({ jsonrpc: "2.0", id: m.id ?? null, ...body });
  const fail = (code: number, message: string) => reply({ error: { code, message } });

  if (typeof m.method !== "string") return fail(-32600, "Invalid request");
  if (m.id === undefined) return null;

  switch (m.method) {
    case "initialize": {
      const asked = String(m.params?.protocolVersion);
      return reply({
        result: {
          protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "kgp-md-rules", version: "1.0.0" },
          instructions: INSTRUCTIONS,
        },
      });
    }
    case "ping":
      return reply({ result: {} });
    case "tools/list":
      return reply({
        result: {
          tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: z.toJSONSchema(t.input) })),
        },
      });
    case "tools/call": {
      const result = await callTool(m.params ?? {}, db, by);
      return result ? reply({ result }) : fail(-32602, `Unknown tool: ${String(m.params?.name)}`);
    }
    default:
      return fail(-32601, `Method not found: ${m.method}`);
  }
}
