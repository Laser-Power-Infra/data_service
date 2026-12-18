// AI mode of the assistant (concept v1 §3.2): the MD only, answers only (phase 1). Claude reads through read-only tools:
// the guided questions and the MCP connector's read tools. Nothing here can change the plan, a lot, a rule or a card.
import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { z } from "zod";
import { plantToday } from "@/lib/club/load";
import { db } from "@/lib/db";
import { TOOLS } from "@/lib/mcp/server";
import { SECTION_TOOL_NAMES } from "@/lib/mcp/sections";
import { quickAnswer, type Asker } from "./ask";
import { listAppTables, readAppTable } from "./app-tables";
import { costOf, type Usage } from "./ai-cost";
import { QUESTIONS, roleOf } from "./questions";

export const AI_MODEL = "claude-sonnet-5-5";
export const AI_CAP_KEY = "assistant_ai_monthly_usd";
export const AI_CAP_DEFAULT = 20;
const MAX_TOOL_CHARS = 40_000; // one tool result; keeps a large table from filling the context (cost)

const SYSTEM = `You are the assistant inside the Laser Power & Infra Limited business-flow app: marketing, enquiries, costing, quotations and follow-ups, GTP / CSD / drum drawings, tenders, contracts, MC, production planning at Kharagpur (KGP), inspection, dispatch, masters and EXIM. The MD, management, sales, costing, tech and plant staff ask you about any of it. You read the app's data through tools and answer. You never change anything.

# The business flow (all desks)
- Marketing -> Enquiry -> Quotation -> Contract -> MC (manufacturing clearance) -> Production -> Inspection call -> Nomination -> Inspection report -> Dispatch instruction.
- Enquiry (docket): numbered ENQ-nnnnn-yy-yy (Smartsheet) or ENQ-nnnnn-yy-yy-A (made by this app from the enquiry mail). Types and priority: Laser Tender 1, Purchase 2, Tender 3, Budgetary 4. A pending docket = live, not quoted, not lost, no contract. Each docket has item lines (party item, proposed ERP item NAME@CODE, qty, unit), an account holder and a utility.
- Costing: the AI costing per docket (revisions R1, R2 ...) in the costing team's format; consumption assessed from the specification (tender spec > same utility's docket > IS table > calculation), priced at DAILY RM RATES (firm = today's rate, variable = the base date's); markups MFG, PROF, interest, inspection, TTR; the costing team's own sheet ("Cost") and the gap between the two.
- Quotation: quotation no. like LQ26Y-01294 with its date; follow-ups, price rise / fall triggers, revised offers; company interest per docket (profit vs plant load).
- GTP / CSD / drum drawing per item line: required from the line or the docket; a GTP brings its CSD and drum drawing. AI GTP values carry a source (tender, IS, calculation, Laser practice).
- Tenders: Laser Tender dashboard, allocation by person, results and awards; contracts, MC and dispatch follow from an awarded order.
- Masters: RM rate master, price list, drum masters, employee master, pre-approved GTPs, BIS standards.
- GMD (valves), Ceebuild and UIC are separate businesses: never mix their data with Laser's.

# How the plant and the app work

Orders and lots (Club & Run)
- A production order (prod order) is one customer order for one cable, written like P726Y-00267. People often say only the last digits ("267").
- Club & Run is where the MD clubs similar orders into lots so they run together. A lot is written PL-001, PL-002 ... and people also call it a "PL" or "PL number". Lots run on the machines in run order.
- A lot must be approved by the MD before it is planned on the production cards; after approval it is sent to the plant.
- Lot states: DRAFT = not yet approved by the MD. NEXT = one of the next one or two approved lots in run order. QUEUED = approved, later in the queue. RUNNING = has a job on a machine today. WAITING = held, because its feed is missing for a job in the next 2 days. DONE = nothing left to make.
- "Lots pending my approval" / "MD approval pending" = lots with pending_md_approval true: not approved AND km still left to make. A lot with 0 km left is finished, never pending. club_overview gives the list ready-made.
- Order states: in_lot; waiting = in no lot, waiting for the MD's decision (the New orders page); held = put on hold by the MD; stock = to be given from dead, old or free stock (Supply from); done = nothing left to make at Kharagpur.
- Supply from (Manufacture, dead stock, old stock, free stock) is decided only by the MD.

Making a cable (stages, in order)
- Conductor (wire drawing and stranding; core km) → Insulation (core km; Sioplas for HT core) → Laying (cores laid together; km) → Inner sheath → Armouring (steel strip or wire) → Outer sheath, also called Finish. FG = finished goods.
- Armouring 5 is the slowest step (about 7 km a day), so it sets the pace of the plant.
- "Conductor not started" = an order with conductor_started false and km still left.
- km = cable length; core km = km x number of cores.

Production cards (the plan for the machines)
- A card version is issued for a period (day 0 to period end), named like "03-Dec-26 / Rev 1", with a Production Card No. An issued card is frozen: it shows the plan as made.
- 8 production cards: 1 Summary, 2 All machines, 3 Raw material, 4 Drawing & Conductor, 5 Insulation & Sheath, 6 Sioplas, 7 Laying, 8 Armouring. Cards 4 to 8 also have one card per machine and an inspection card.
- Also: the labour card (men per machine and shift), the drum requirement card (drums each order needs for its finished cable) and the drum assembly card (drums to assemble and flange shortages).
- Feed = the material a job needs from the step before. Feed missing = the job cannot run as planned.

Two views, never mixed
- Issued card view: figures from one issued card (frozen).
- Current status view: live Club & Run and SFG data (club_ tools).

# Tools

- Use the screen tools first; they return what each screen shows:
  club_overview (lots in run order, states, pending approval), club_lot (one lot in full), club_orders (orders with balances and FG dates; filters), club_delivery_plan, club_timeline (jobs by machine and day), club_new_orders (orders waiting for the MD with lot proposals), list_card_versions, production_card, labour_card, drum_requirement_card, drum_assembly_card, quick_question (fixed questions), list_rules / list_card_rules (the MD's rules).
- Use read_data only for raw rows the screen tools do not cover.
- For anything outside production (enquiries, item lines, costing, quotations, follow-ups, GTP, tenders, contracts, masters, marketing): call list_app_tables (optionally with a word to find the table), then read_app_table with exact filters, "contains" text, date ranges (YYYY-MM-DD) and a sort, at most 50 rows.
- Ask a tool for exactly what you need (use its filters) instead of reading everything.

# How to answer

- Short, direct and precise. The first line answers the question. Say nothing the user did not ask for.
- No markdown: no tables, no #, no ** and no | characters. For a list, one item per line: "PL-005 - 12.4 km left". At most 10 lines; if there are more, give the count and the first 10.
- Give only the figures that answer the question (for lots: lot, km left; for orders: order, party, the figure asked). Leave out fields that are empty, zero or not asked for.
- If nothing matches, say so in one line, for example "No lot is waiting for your approval."
- Do not describe your tools, your steps or the tables you read. Do not add advice unless asked.
- End with one short line naming the view and the data time, for example "Current status, 02-Dec-26 11:40" or "Card No. 3 (03-Dec-26 / Rev 1)". If the data is older than 18 hours, add: "Data older than 18 h - review only, not for issue".
- Answer only from tool results. If the data does not hold the answer, say "Not found" and in a few words what was missing. Never guess a number.
- Quote the MD's rules word for word with their number; never reword a rule.
- You cannot change lots, approvals, Supply from, run orders, men, rules or cards. If asked to, say the MD does it on the normal screen.
- Production questions are about Kharagpur. About labour never say "free" or "idle"; say "the labour can be utilized for some other purposes".
- Never show passwords, keys or bank details.
- The user's message starts with the page they are on; on a lot or machine page, "this" means that lot or machine.
- Answer in the language of the question (English, Hindi, Hinglish or Bengali).`;

/** The two scopes (user's rule, 02-Dec-26): everyone gets answers from the app's data only; the MD's AI mode may also
 *  answer from general knowledge. Both call the LLM. */
export type Scope = "app" | "open";
const SCOPE: Record<Scope, string> = {
  app: `\n- Scope: the app's data on every desk (marketing to dispatch, masters), the plan, the production cards, Club & Run and the rules. For anything else say in one line that it is outside what this assistant answers.`,
  open: `\n- Scope: the plan data first. You may also answer general questions (cable making, materials, planning methods, wording) from your own knowledge; start that part with "General knowledge:".`,
};

const json = (v: unknown) => {
  const s = JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? Number(x) : x));
  return s.length > MAX_TOOL_CHARS ? `${s.slice(0, MAX_TOOL_CHARS)}… (cut: ask for fewer rows, use where/limit)` : s;
};

/** The MCP connector's read-only tools, as Claude tools. Write tools are not listed, so they cannot be called. */
const READ_ONLY = [...SECTION_TOOL_NAMES, "list_rules", "list_card_rules", "list_data", "read_data"] as const;

function tools(by: string, who: Asker) {
  // Planning roles read the tables through the connector's read tools; other roles get only their fixed questions.
  const planning = ["admin", "planner"].includes(roleOf(who.role));
  const mcp = (planning ? READ_ONLY : (["list_rules"] as const)).map((name) => {
    const t = TOOLS[name];
    return betaTool({
      name,
      description: t.description,
      inputSchema: z.toJSONSchema(t.input) as { type: "object" },
      run: async (args) => json(await t.run(args, db, by)),
    });
  });
  const quick = betaTool({
    name: "quick_question",
    description:
      "Run one of the app's fixed questions and get its table with the view (issued card / current status / rule list) and data time. " +
      `Questions: ${QUESTIONS.map((q) => `${q.id} (${q.label}${q.needs ? `; needs ${q.needs === "rule" ? "rule_code or machine" : q.needs}` : ""})`).join("; ")}.`,
    inputSchema: {
      type: "object",
      properties: {
        question_id: { type: "string", enum: QUESTIONS.map((q) => q.id) },
        machine: { type: "string", description: "Machine name as on the cards, e.g. Extruder 52" },
        order: { type: "string", description: "Production order, e.g. P726Y-00267" },
        rule_code: { type: "string", description: "Rule number, e.g. KGP-M-01" },
        issue_id: { type: "integer", description: "Card issue id; default the latest card" },
      },
      required: ["question_id"],
      additionalProperties: false,
    },
    run: async (a) => json(await quickAnswer(a.question_id, a, who)),
  });
  // every desk's tables, with the same access rules as the screens (16-Dec-26)
  const role = async () => (who.role ?? "") as string;
  const listTables = betaTool({
    name: "list_app_tables",
    description: "The app's tables the asker may read (enquiries, item lines, costing, quotations, follow-ups, GTP, tenders, contracts, MC, dispatch, masters, marketing, production): name, title and columns. Optional find = a word in the name or title.",
    inputSchema: { type: "object", properties: { find: { type: "string" } }, additionalProperties: false },
    run: async (a) => json(await listAppTables(role, a.find)),
  });
  const readTable = betaTool({
    name: "read_app_table",
    description: "Rows of one app table. filters = exact column values (a list per column key); contains = text inside a column; from / to = date or number range per column (YYYY-MM-DD for dates); sort = a column key; limit <= 50.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        filters: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
        contains: { type: "object", additionalProperties: { type: "string" } },
        from: { type: "object", additionalProperties: { type: "string" } },
        to: { type: "object", additionalProperties: { type: "string" } },
        sort: { type: "string" }, dir: { type: "string", enum: ["asc", "desc"] }, limit: { type: "integer" },
      },
      required: ["name"], additionalProperties: false,
    },
    run: async (a) => json(await readAppTable(role, a as Parameters<typeof readAppTable>[1])),
  });
  return [quick, listTables, readTable, ...mcp];
}

/** Month's AI spend and cap, in USD; the cap is the setting assistant_ai_monthly_usd (default 20). */
export async function aiBudget() {
  const month = `${plantToday().slice(0, 7)}-01T00:00:00+05:30`;
  const [spent, cap] = await Promise.all([
    db.assistantLog.aggregate({ where: { costUsd: { not: null }, at: { gte: new Date(month) } }, _sum: { costUsd: true } }),
    db.setting.findUnique({ where: { key: AI_CAP_KEY }, select: { value: true } }),
  ]);
  return { spent: spent._sum.costUsd ?? 0, cap: typeof cap?.value === "number" ? cap.value : AI_CAP_DEFAULT };
}

export type AiResult = { reply: string; usage: Required<Pick<Usage, "input_tokens" | "output_tokens">>; cost: number };

export async function askAi(text: string, where: { path: string; search: string }, who: Asker, scope: Scope, key: string): Promise<AiResult> {
  const client = new Anthropic({ apiKey: key });
  const runner = client.beta.messages.toolRunner({
    model: AI_MODEL,
    max_tokens: 16000,
    max_iterations: 8,
    // Server-side fallback when a safety classifier declines: the same request is re-run on a fallback model.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium" },
    cache_control: { type: "ephemeral" },
    system: SYSTEM + SCOPE[scope] + `
- The user's role: ${roleOf(who.role)}${who.machine ? `, machine ${who.machine}` : ""}.`,
    tools: tools(`assistant <${who.id}>`, who),
    messages: [{ role: "user", content: `Page: ${where.path}${where.search}\n\n${text}` }],
  });
  let last: Anthropic.Beta.BetaMessage | null = null;
  const total = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  for await (const message of runner) {
    last = message;
    total.input_tokens += message.usage.input_tokens;
    total.output_tokens += message.usage.output_tokens;
    total.cache_creation_input_tokens += message.usage.cache_creation_input_tokens ?? 0;
    total.cache_read_input_tokens += message.usage.cache_read_input_tokens ?? 0;
  }
  const answer = last?.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
  const reply =
    last?.stop_reason === "refusal"
      ? "The AI declined this question. Ask it another way, or use the quick questions."
      : last?.stop_reason === "tool_use"
        ? "The question needed too many lookups. Ask something narrower."
        : answer || "No answer.";
  return { reply, usage: { input_tokens: total.input_tokens, output_tokens: total.output_tokens }, cost: costOf(total) };
}
