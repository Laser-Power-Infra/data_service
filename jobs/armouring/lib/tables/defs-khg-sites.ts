// Cable mfg unit new – the subject trackers in the KHG website database (gates, activities, meeting updates, items, land
// filling daily entries, boundary wall, drum cages) and the Shed A, B, C layout blocks. Read only; admin and directors.
// Scope key of the subject tables: subject codes joined by "," and, after "~", a word the activity title must contain
// ("LAYOUT,EXPANSION~crane").
import { Prisma } from "../generated/prisma/client.ts";
import { BLOCKS, KIND_LABEL } from "../khg-unit/shed-layout.ts";
import { PENDING as SLD_WAITING, PLAN as SLD_PLAN, machineRows as sldMachineRows, waitingRows as sldWaitingRows } from "../khg/apps/shed-layout-discussion.ts";
import type { RowsTableDef, SqlTableDef, TableScope } from "./defs.ts";

const ROLES = ["admin", "director"] as const;
const def = (d: Omit<SqlTableDef, "roles">): SqlTableDef => ({ ...d, roles: ROLES });
const subjects = (s: TableScope) => (s.key ?? "").split("~")[0] ?? "";
const word = (s: TableScope) => (s.key ?? "").split("~")[1] ?? "";
const inSubjects = (s: TableScope, col = "subject_code") => Prisma.sql`${Prisma.raw(col)} = ANY(string_to_array(${subjects(s)}, ','))`;
const day = (col: string) => Prisma.raw(`to_char(${col}, 'YYYY-MM-DD')`);

const STATUS_TONES = { Completed: "good", "In Progress": "accent", Blocked: "critical", "On Hold": "warning", "Not Started": "neutral" } as const;
const RAG_TONES = { Green: "good", Amber: "warning", Red: "critical", Grey: "neutral" } as const;
const DELAY_TONES = { "On time": "good", "On track": "good", "Finished late": "warning", Overdue: "critical", "No plan date": "neutral" } as const;

export const KHG_SITE_TABLES = {
  "khg-gates": def({
    name: "khg-gates",
    title: "Gates",
    source: (s) => Prisma.sql`(
      SELECT subject_code || '|' || gate_code AS id, gate_code AS gate, gate_name AS name, total::int, completed::int, in_progress::int AS "inProgress",
             not_started::int AS "notStarted", overdue::int, red::int, owner_unassigned::int AS "noOwner", pct_complete::int AS pct, gate_status AS status
      FROM khg.v_gate_summary WHERE ${inSubjects(s)}) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "gate", label: "Gate", kind: "text" },
      { key: "name", label: "Gate name", kind: "text" },
      { key: "total", label: "Activities", kind: "number", format: "int" },
      { key: "completed", label: "Completed", kind: "number", format: "int" },
      { key: "inProgress", label: "In progress", kind: "number", format: "int" },
      { key: "notStarted", label: "Not started", kind: "number", format: "int" },
      { key: "overdue", label: "Overdue", kind: "number", format: "int" },
      { key: "red", label: "Red", kind: "number", format: "int" },
      { key: "noOwner", label: "No owner", kind: "number", format: "int" },
      { key: "pct", label: "% complete", kind: "number", format: "int" },
      { key: "status", label: "Gate status", kind: "text", tones: { Closed: "good", Open: "accent", "Has overdue items": "critical" } },
    ],
    defaultOrder: Prisma.sql`"gate" ASC`,
    defaultSort: { key: "gate", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 10,
  }),
  "khg-activities": def({
    name: "khg-activities",
    title: "Activities",
    source: (s) => Prisma.sql`(
      SELECT subject_code || '|' || activity_id AS id, activity_id AS activity, coalesce(gate_code, '') AS gate, title,
             coalesce(workstream, '') AS workstream, coalesce(area, '') AS area, coalesce(responsible, '') AS responsible,
             coalesce(vendor_agency, '') AS vendor, ${day("planned_start")} AS "plannedStart", ${day("planned_finish")} AS "plannedFinish",
             ${day("actual_finish")} AS "actualFinish", status::text AS status, delay_status AS delay, days_delay::int AS "daysDelay", rag::text AS rag,
             coalesce(blocker, '') AS blocker, coalesce(next_action, '') AS "nextAction", ${day("next_action_due")} AS "nextDue",
             coalesce(remarks, '') AS remarks, coalesce(last_meeting_update, '') AS "lastUpdate"
      FROM khg.v_activity WHERE ${inSubjects(s)} AND (${word(s)} = '' OR title ILIKE '%' || ${word(s)} || '%')) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "activity", label: "ID", kind: "text" },
      { key: "gate", label: "Gate", kind: "text" },
      { key: "title", label: "Activity / milestone", kind: "text" },
      { key: "workstream", label: "Workstream", kind: "text" },
      { key: "area", label: "Area", kind: "text" },
      { key: "responsible", label: "Responsible", kind: "text" },
      { key: "vendor", label: "Vendor / contractor", kind: "text" },
      { key: "plannedStart", label: "Planned start", kind: "day" },
      { key: "plannedFinish", label: "Planned finish", kind: "day" },
      { key: "actualFinish", label: "Actual finish", kind: "day" },
      { key: "status", label: "Status", kind: "text", tones: STATUS_TONES },
      { key: "delay", label: "Delay status", kind: "text", tones: DELAY_TONES },
      { key: "daysDelay", label: "Days late", kind: "number", format: "int" },
      { key: "rag", label: "RAG", kind: "text", tones: RAG_TONES },
      { key: "blocker", label: "Blocker", kind: "text" },
      { key: "nextAction", label: "Next action", kind: "text" },
      { key: "nextDue", label: "Next action due", kind: "day" },
      { key: "remarks", label: "Remarks", kind: "text" },
      { key: "lastUpdate", label: "Last meeting update", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"gate" = '' ASC, "gate" ASC, "activity" ASC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
    stats: [
      { label: "Activities", sql: Prisma.sql`count(*)` },
      { label: "Completed", sql: Prisma.sql`count(*) FILTER (WHERE "status" = 'Completed')` },
      { label: "In progress", sql: Prisma.sql`count(*) FILTER (WHERE "status" = 'In Progress')` },
      { label: "Overdue", sql: Prisma.sql`count(*) FILTER (WHERE "delay" = 'Overdue')` },
      { label: "Red", sql: Prisma.sql`count(*) FILTER (WHERE "rag" = 'Red')` },
    ],
  }),
  "khg-meeting-updates": def({
    name: "khg-meeting-updates",
    title: "Meeting updates",
    source: (s) => Prisma.sql`(
      SELECT update_id::text AS id, ${day("meeting_date")} AS day, activity_id AS activity, coalesce(activity, '') AS about, update_text AS update,
             approve AS approved, coalesce(approved_by, '') AS "approvedBy"
      FROM khg.meeting_update WHERE ${inSubjects(s)}) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "day", label: "Meeting", kind: "day" },
      { key: "activity", label: "Activity ID", kind: "text" },
      { key: "about", label: "Activity", kind: "text" },
      { key: "update", label: "Update", kind: "text" },
      { key: "approved", label: "Approved", kind: "bool" },
      { key: "approvedBy", label: "Approved by", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"day" DESC`,
    defaultSort: { key: "day", dir: "desc" },
    tiebreak: Prisma.sql`"id"::int ASC`,
    defaultSize: 10,
  }),
  "khg-items-required": def({
    name: "khg-items-required",
    title: "Items required",
    source: (s) => Prisma.sql`(
      SELECT subject_code || '|' || item_id AS id, item_id AS item_no, coalesce(activity_id, '') AS activity, item, coalesce(specification, '') AS spec,
             coalesce(unit, '') AS unit, required_qty::float8 AS required, available_qty::float8 AS available, balance_qty::float8 AS balance,
             confirmed_rate::float8 AS rate, nullif(estimated_amount, 0)::float8 AS estimate, ${day("required_by")} AS "requiredBy",
             coalesce(procurement_status, '') AS procurement, coalesce(responsible, '') AS responsible, coalesce(vendor, '') AS vendor, coalesce(remarks, '') AS remarks
      FROM khg.item_required WHERE ${inSubjects(s)}) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "item_no", label: "Item no", kind: "text" },
      { key: "activity", label: "Activity", kind: "text" },
      { key: "item", label: "Item / requirement", kind: "text" },
      { key: "spec", label: "Specification", kind: "text" },
      { key: "unit", label: "Unit", kind: "text" },
      { key: "required", label: "Required", kind: "number", format: "plain" },
      { key: "available", label: "Available", kind: "number", format: "plain" },
      { key: "balance", label: "Balance", kind: "number", format: "plain" },
      { key: "rate", label: "Confirmed rate Rs", kind: "number", format: "plain" },
      { key: "estimate", label: "Estimate Rs", kind: "number", format: "int" },
      { key: "requiredBy", label: "Required by", kind: "day" },
      { key: "procurement", label: "Procurement status", kind: "text" },
      { key: "responsible", label: "Responsible", kind: "text" },
      { key: "vendor", label: "Vendor / contractor", kind: "text" },
      { key: "remarks", label: "Remarks", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"item_no" ASC`,
    defaultSort: { key: "item_no", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 10,
  }),
  "khg-open-points": def({
    name: "khg-open-points",
    title: "Open for the next meeting",
    source: (s) => Prisma.sql`(SELECT ref AS id, ref, text FROM khg.v_open_for_meeting WHERE ${inSubjects(s)} AND text IS NOT NULL) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "ref", label: "Activity / question", kind: "text" },
      { key: "text", label: "Blocker or next action", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"ref" ASC`,
    defaultSort: { key: "ref", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 10,
  }),
  "khg-discussion-notes": def({
    name: "khg-discussion-notes",
    title: "Discussion notes",
    source: (s) => Prisma.sql`(
      SELECT subject_code || '|' || note_id AS id, note_id AS note, ${day("note_date")} AS day, coalesce(topic, '') AS topic,
             array_to_string(linked_ids, ', ') AS linked, discussed, coalesce(decision_status, '') AS decision, coalesce(owner, '') AS owner,
             coalesce(next_step, '') AS "nextStep", coalesce(supersedes, '') AS supersedes, coalesce(source, '') AS source
      FROM khg.discussion_note WHERE ${inSubjects(s)}) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "note", label: "Note", kind: "text" },
      { key: "day", label: "Date", kind: "day" },
      { key: "topic", label: "Topic", kind: "text" },
      { key: "linked", label: "Linked activity / item", kind: "text" },
      { key: "discussed", label: "Discussed / decided", kind: "text" },
      { key: "decision", label: "Decision status", kind: "text" },
      { key: "owner", label: "Owner", kind: "text" },
      { key: "nextStep", label: "Next step", kind: "text" },
      { key: "supersedes", label: "Supersedes", kind: "text" },
      { key: "source", label: "Source", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"day" DESC, "note" DESC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 10,
  }),
  "khg-lf-entries": def({
    name: "khg-lf-entries",
    title: "Land filling – daily entries",
    source: () => Prisma.sql`(
      SELECT entry_id::text AS id, ${day("entry_date")} AS day, activity_id AS activity, material, coalesce(cost_class, '') AS "costClass",
             coalesce(supplier, '') AS supplier, coalesce(trim(vehicle_ref), '') AS vehicle, quantity::float8 AS qty, unit, rate::float8 AS rate,
             freight::float8 AS freight, amount::float8 AS amount, coalesce(responsible, '') AS responsible, coalesce(evidence_link, '') AS evidence, coalesce(remarks, '') AS remarks
      FROM khg.lf_daily_entry) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "day", label: "Date", kind: "day" },
      { key: "activity", label: "Activity", kind: "text" },
      { key: "material", label: "Material / service", kind: "text" },
      { key: "costClass", label: "Cost class", kind: "text" },
      { key: "supplier", label: "Supplier", kind: "text" },
      { key: "vehicle", label: "Vehicle / bill", kind: "text" },
      { key: "qty", label: "Quantity", kind: "number", format: "plain" },
      { key: "unit", label: "Unit", kind: "text" },
      { key: "rate", label: "Rate Rs", kind: "number", format: "plain" },
      { key: "freight", label: "Freight Rs", kind: "number", format: "int" },
      { key: "amount", label: "Amount Rs", kind: "number", format: "int" },
      { key: "responsible", label: "Responsible", kind: "text" },
      { key: "evidence", label: "Evidence", kind: "text", link: true },
      { key: "remarks", label: "Remarks", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"day" DESC`,
    defaultSort: { key: "day", dir: "desc" },
    tiebreak: Prisma.sql`"id"::int DESC`,
    defaultSize: 25,
    stats: [
      { label: "Entries", sql: Prisma.sql`count(*)` },
      { label: "Tonnes", sql: Prisma.sql`round(coalesce(sum("qty") FILTER (WHERE "unit" = 'tonne'), 0))` },
      { label: "Amount Rs", sql: Prisma.sql`round(coalesce(sum("amount"), 0))` },
    ],
  }),
  "khg-lf-cost": def({
    name: "khg-lf-cost",
    title: "Land filling – spent against the requirement estimate",
    source: () => Prisma.sql`(SELECT activity_id || '|' || item AS id, activity_id AS activity, item, nullif(budget, 0)::float8 AS budget, spent::float8 AS spent, CASE WHEN budget > 0 THEN over_under::float8 END AS "overUnder" FROM khg.v_lf_cost_vs_budget) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "activity", label: "Activity", kind: "text" },
      { key: "item", label: "Item", kind: "text" },
      { key: "budget", label: "Estimate Rs", kind: "number", format: "int" },
      { key: "spent", label: "Spent Rs (daily entries)", kind: "number", format: "int" },
      { key: "overUnder", label: "Over (+) / under (−) Rs", kind: "number", format: "int" },
    ],
    defaultOrder: Prisma.sql`"activity" ASC`,
    defaultSort: { key: "activity", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 10,
  }),
  "khg-wall-quotations": def({
    name: "khg-wall-quotations",
    title: "Boundary wall – quotations",
    source: () => Prisma.sql`(
      SELECT wq_id::text AS id, vendor, ${day("quotation_date")} AS day, coalesce(wall_type, '') AS type, length_m::float8 AS length, amount::float8 AS amount,
             per_metre::float8 AS "perMetre", coalesce(gst_included, '') AS gst, validity_days AS validity, completion_days AS completion,
             coalesce(file_link, '') AS file, coalesce(remarks, '') AS remarks
      FROM khg.wall_quotation) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "vendor", label: "Vendor", kind: "text" },
      { key: "day", label: "Quotation date", kind: "day" },
      { key: "type", label: "Wall type", kind: "text" },
      { key: "length", label: "Length (m)", kind: "number", format: "plain" },
      { key: "amount", label: "Amount Rs", kind: "number", format: "int" },
      { key: "perMetre", label: "Per metre Rs", kind: "number", format: "int" },
      { key: "gst", label: "GST included?", kind: "text" },
      { key: "validity", label: "Validity (days)", kind: "number", format: "int" },
      { key: "completion", label: "Completion (days)", kind: "number", format: "int" },
      { key: "file", label: "Quotation file", kind: "text", link: true },
      { key: "remarks", label: "Remarks", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"perMetre" ASC NULLS LAST`,
    defaultSort: { key: "perMetre", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 10,
  }),
  "khg-wall-segments": def({
    name: "khg-wall-segments",
    title: "Boundary wall – segment survey",
    source: () => Prisma.sql`(
      SELECT segment_no::text AS id, segment_no AS no, coalesce(from_mark, '') AS "from", coalesce(to_mark, '') AS "to", length_m::float8 AS length,
             height_m::float8 AS height, coalesce(side, '') AS side, wall_exists AS exists, coalesce(wall_type, '') AS type, coalesce(condition, '') AS condition,
             coalesce(action, '') AS action, coalesce(photo_link, '') AS photo, coalesce(remarks, '') AS remarks
      FROM khg.wall_segment) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "no", label: "Segment", kind: "number", format: "int" },
      { key: "from", label: "From", kind: "text" },
      { key: "to", label: "To", kind: "text" },
      { key: "length", label: "Length (m)", kind: "number", format: "plain" },
      { key: "height", label: "Height (m)", kind: "number", format: "plain" },
      { key: "side", label: "Side", kind: "text" },
      { key: "exists", label: "Wall exists", kind: "bool" },
      { key: "type", label: "Wall type", kind: "text" },
      { key: "condition", label: "Condition", kind: "text" },
      { key: "action", label: "Action", kind: "text" },
      { key: "photo", label: "Photo", kind: "text", link: true },
      { key: "remarks", label: "Remarks", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"no" ASC`,
    defaultSort: { key: "no", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 10,
  }),
  "khg-cage-status": def({
    name: "khg-cage-status",
    title: "Drum storage cages",
    source: () => Prisma.sql`(
      SELECT cage_id AS id, cage_id AS cage, coalesce(holder, '') AS holder, ${day("handed_over_on")} AS "handedOver", ${day("planned_handover")} AS "plannedHandover",
             stages::int, stages_done::int AS done, coalesce(current_stage::text, '') AS "current", state
      FROM khg.v_cage_status) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "cage", label: "Cage", kind: "text" },
      { key: "state", label: "State", kind: "text", tones: { "Handed over": "good", "Ready for handover": "accent", "In progress": "warning" } },
      { key: "current", label: "Current stage", kind: "text" },
      { key: "done", label: "Stages done", kind: "number", format: "int" },
      { key: "stages", label: "Stages", kind: "number", format: "int" },
      { key: "handedOver", label: "Handed over on", kind: "day" },
      { key: "plannedHandover", label: "Planned handover", kind: "day" },
      { key: "holder", label: "Holder (damage repairs)", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"cage" ASC`,
    defaultSort: { key: "cage", dir: "asc" },
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 10,
  }),
  "khg-cage-work": def({
    name: "khg-cage-work",
    title: "Cage work",
    source: () => Prisma.sql`(
      SELECT sr_no::text AS id, cage_id AS cage, stage::text AS stage, coalesce(description, '') AS work, coalesce(contractor, '') AS contractor,
             coalesce(responsible, '') AS responsible, ${day("start_date")} AS start, ${day("target_date")} AS target, status::text AS status,
             ${day("done_date")} AS done, days_overdue::int AS overdue, coalesce(remarks, '') AS remarks, coalesce(last_meeting_update, '') AS "lastUpdate"
      FROM khg.v_cage_work) t`,
    columns: [
      { key: "id", label: "Id", kind: "text", hidden: true },
      { key: "cage", label: "Cage", kind: "text" },
      { key: "stage", label: "Stage", kind: "text" },
      { key: "work", label: "Work", kind: "text" },
      { key: "contractor", label: "Contractor", kind: "text" },
      { key: "responsible", label: "Responsible", kind: "text" },
      { key: "start", label: "Start", kind: "day" },
      { key: "target", label: "Target", kind: "day" },
      { key: "status", label: "Status", kind: "text", tones: { Done: "good", "In progress": "accent", "Not started": "neutral", "On hold": "warning" } },
      { key: "done", label: "Done on", kind: "day" },
      { key: "overdue", label: "Days overdue", kind: "number", format: "int" },
      { key: "remarks", label: "Remarks", kind: "text" },
      { key: "lastUpdate", label: "Last meeting update", kind: "text" },
    ],
    defaultOrder: Prisma.sql`"cage" ASC, "id"::int ASC`,
    defaultSort: null,
    tiebreak: Prisma.sql`"id" ASC`,
    defaultSize: 25,
  }),
} satisfies Record<string, SqlTableDef>;

/** The layout drawing's blocks (lib/khg-unit/shed-layout.ts), as the drawing's "All blocks" list. */
export const KHG_LAYOUT_TABLES = {
  "khg-shed-blocks": {
    name: "khg-shed-blocks",
    title: "All blocks",
    columns: [
      { key: "id", label: "#", kind: "text" },
      { key: "block", label: "Block", kind: "text" },
      { key: "kind", label: "Kind", kind: "text" },
      { key: "bay", label: "Shed / bay", kind: "text" },
      { key: "size", label: "Size, m", kind: "text" },
      { key: "note", label: "Note", kind: "text" },
    ],
    defaultSort: null,
    defaultSize: 50,
    roles: ROLES,
    rows: async () => BLOCKS.map(([id, block, bay, , , w, h, k, note]) => ({ id, block, kind: KIND_LABEL[k], bay, size: `${w} × ${h}`, note })),
  },
  // The two lists typed into the Shed layout discussion app (lib/khg/apps/shed-layout-discussion.ts), headings as in the app.
  "khg-sld-machines": {
    name: "khg-sld-machines",
    title: SLD_PLAN.machines.title,
    columns: [
      { key: "no", label: SLD_PLAN.machines.head[0], kind: "text" },
      { key: "block", label: SLD_PLAN.machines.head[1], kind: "text" },
      { key: "size", label: SLD_PLAN.machines.head[2], kind: "text" },
      { key: "bay", label: SLD_PLAN.machines.head[3], kind: "text" },
    ],
    defaultSort: null,
    defaultSize: 50,
    roles: ROLES,
    rows: async () => sldMachineRows(),
  },
  "khg-sld-waiting": {
    name: "khg-sld-waiting",
    title: SLD_WAITING.title,
    columns: [
      { key: "who", label: SLD_WAITING.head[0], kind: "text" },
      { key: "what", label: SLD_WAITING.head[1], kind: "text" },
      { key: "asked", label: SLD_WAITING.head[2], kind: "text" },
      { key: "status", label: SLD_WAITING.head[3], kind: "text" },
    ],
    defaultSort: null,
    defaultSize: 50,
    roles: ROLES,
    rows: async () => sldWaitingRows(),
  },
} satisfies Record<string, RowsTableDef>;
