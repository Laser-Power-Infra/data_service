// The KHG subject trackers (Developer Guide 3.3: Expansion, CCV Line Building, Extruder, Land Filling, Boundary Wall, Drum
// Storage Cage) → schema khg (gate, activity, item_required, meeting_update, question_answer, lf_daily_entry, wall_*,
// cage_work), as the MD's sheet_map says. Read only: nothing is written to a sheet. planTrackers is pure; syncTrackers
// replaces the loaded subjects' rows in one transaction.
import type { PrismaClient } from "../generated/prisma/client.ts";
import { numberOf, textOf } from "./parse.ts";

export type Grid = { tab: string; rows: string[][] };

export const TRACKER = {
  expansion: "1Z4slaGeYNXHO0glHS5lZZvkIzJuZLKemWgB5myIfvPo",
  building: "1fH7tO6RNUlNsraVkMd5z3sPUEh-LzeY8e6n9QQYLDN8",
  extruder: "1RJXMlI7NsO7Out5jFXDyEMMPJdDrGHeXm0ETG6DIkPI",
  landfill: "1U_iSHSeLGB8F7cBdZ1k80p_9jenkPCBv91ea55My64o",
  wall: "1NgEAbIgtXvXDNQ4e_A6eegPMLV5Ryb3gT8ZscOz8FoQ",
  cages: "1gdGL6EyRxwMEH_vsffEFro1eByzE4yZP82EWYyXzI34",
} as const;

/** Which subject a tracker sheet fills (sheet_map / subject.sheet_id). The wall sheet has no subject rows. */
const SUBJECT: Record<string, string | null> = {
  [TRACKER.expansion]: "EXPANSION",
  [TRACKER.building]: "LAYOUT",
  [TRACKER.extruder]: "EXTRUDER",
  [TRACKER.landfill]: "LANDFILL",
  [TRACKER.cages]: "CAGES",
  [TRACKER.wall]: null,
};
/** sheet_map: "subject EXPANSION (+ LINTU rows G3-01, G3-02, G4-02)" – the lean-to shed rows of the Expansion tracker. */
export const LINTU_ROWS = ["G3-01", "G3-02", "G4-02"];

const MON: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };
/** A date as the trackers write it ("16-Sep-26", "22-Oct-2026", "23.11.2026", "21-Nov-2026 (recd 03-Dec)") → "YYYY-MM-DD". */
export function dayOf(v: unknown): string | null {
  const s = String(v ?? "");
  let m = /(\d{1,2})[- ]([A-Za-z]{3})[- ]?(\d{4}|\d{2})\b/.exec(s); // also "10-Nov2026" as typed in Daily Entries
  if (m && MON[m[2].toLowerCase()]) return `${m[3].length === 2 ? "20" + m[3] : m[3]}-${MON[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}`;
  m = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/.exec(s);
  if (m && +m[2] >= 1 && +m[2] <= 12) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}
/** The first "dd-Mon-yyyy hh:mm" in a note ("Applied 16-Nov-2026 15:50", "Added as MTG-12 04-Dec-2026 19:09") as IST. */
export function timeIn(v: unknown): string | null {
  const s = String(v ?? "");
  const d = dayOf(s);
  if (!d) return null;
  const t = /\b(\d{1,2}):(\d{2})\b/.exec(s);
  return `${d}T${t ? `${t[1].padStart(2, "0")}:${t[2]}` : "00:00"}:00+05:30`;
}

const ACT_STATUS = ["Not Started", "In Progress", "Blocked", "On Hold", "Completed"] as const;
/** Tracker status → act_status_t; a word the database has no value for keeps "Not Started" and is noted in remarks. */
export function actStatus(v: unknown): { status: (typeof ACT_STATUS)[number]; note: string | null } {
  const s = String(v ?? "").trim();
  const hit = ACT_STATUS.find((x) => x.toLowerCase() === s.toLowerCase()) ?? (/^done$/i.test(s) ? "Completed" : null);
  if (hit) return { status: hit, note: null };
  return { status: /^cancel/i.test(s) ? "On Hold" : "Not Started", note: s ? `Sheet status: ${s}` : null };
}
const CAGE_STAGE = ["Material clearing", "Bed compaction", "Vertical post grouting", "Cage fabrication", "Paver block laying", "Paver block locking", "Other"] as const;
const CAGE_STATUS = ["Not started", "In progress", "Done", "On hold"] as const;
const pick = <T extends string>(vals: readonly T[], v: unknown, dflt: T) => vals.find((x) => x.toLowerCase() === String(v ?? "").trim().toLowerCase()) ?? dflt;

/** Column lookup by header name (first of the synonyms present). */
function cols(header: string[]) {
  const h = header.map((x) => x.trim().toLowerCase());
  return (row: string[], ...names: string[]) => {
    for (const n of names) {
      const i = h.indexOf(n.toLowerCase());
      if (i >= 0) return textOf(row[i]);
    }
    return null;
  };
}
const gateOf = (gate: string | null, id: string) => (/Gate (\d+)/.exec(gate ?? "")?.[1] ? `G${/Gate (\d+)/.exec(gate!)![1]}` : /^G(\d+)-/.exec(id) ? `G${/^G(\d+)-/.exec(id)![1]}` : null);
const join = (...xs: (string | null)[]) => xs.filter(Boolean).join(" · ") || null;

export type TrackerPlan = {
  subjects: string[];
  gates: { subject_code: string; gate_code: string; gate_name: string; covers: string | null }[];
  activities: Record<string, unknown>[];
  items: Record<string, unknown>[];
  updates: Record<string, unknown>[];
  questions: Record<string, unknown>[];
  notes: Record<string, unknown>[];
  lfEntries: Record<string, unknown>[];
  wallSegments: Record<string, unknown>[];
  wallQuotes: Record<string, unknown>[];
  cageWork: Record<string, unknown>[];
  persons: string[];
  wall: boolean;
  skipped: Record<string, number>;
};

/** One tracker sheet's tabs → rows for schema khg. */
export function planTracker(sheetId: string, grids: Grid[], into?: TrackerPlan): TrackerPlan {
  const p: TrackerPlan = into ?? { subjects: [], gates: [], activities: [], items: [], updates: [], questions: [], notes: [], lfEntries: [], wallSegments: [], wallQuotes: [], cageWork: [], persons: [], wall: false, skipped: {} };
  const skip = (why: string) => (p.skipped[why] = (p.skipped[why] ?? 0) + 1);
  const tab = (...names: string[]) => grids.find((g) => names.includes(g.tab.trim()))?.rows ?? null;
  const person = (n: string | null) => (n && !p.persons.includes(n) && p.persons.push(n), n);
  const subject = SUBJECT[sheetId];
  if (subject === undefined) return p;

  if (sheetId === TRACKER.wall) {
    p.wall = true;
    const seg = tab("Segment Survey");
    if (seg) {
      const c = cols(seg[0]);
      for (const r of seg.slice(1)) {
        const no = numberOf(c(r, "Segment No.")), len = numberOf(c(r, "Length (m)"));
        if (no === null || len === null) {
          if (r.some((x) => x.trim())) skip("wall segment without number or length");
          continue;
        }
        const yes = (v: string | null) => (v === null ? null : /^y/i.test(v));
        const action = c(r, "Action");
        p.wallSegments.push({ segment_no: no, from_mark: c(r, "From (pillar / landmark)"), to_mark: c(r, "To (pillar / landmark)"), length_m: len, height_m: numberOf(c(r, "Height (m)")), side: c(r, "Side"), wall_exists: yes(c(r, "Wall exists today?")), wall_type: c(r, "Wall type"), condition: c(r, "Condition"), foundation_visible: yes(c(r, "Foundation visible?")), action: ["Keep as is", "Repair", "Demolish & rebuild", "New wall"].includes(action ?? "") ? action : null, photo_link: c(r, "Photo link"), remarks: c(r, "Remarks") });
      }
    }
    const q = tab("Quotations");
    if (q) {
      const c = cols(q[0]);
      for (const r of q.slice(1)) {
        const vendor = c(r, "Vendor");
        if (!vendor) continue;
        const int = (v: string | null) => (numberOf(v) === null ? null : Math.round(numberOf(v)!));
        p.wallQuotes.push({ vendor, quotation_date: dayOf(c(r, "Quotation date")), wall_type: c(r, "Wall type"), length_m: numberOf(c(r, "Length quoted (m)")), amount: numberOf(c(r, "Total amount (Rs)")), gst_included: c(r, "GST included?"), validity_days: int(c(r, "Validity (days)")), completion_days: int(c(r, "Completion time (days)")), file_link: c(r, "Quotation file link"), remarks: join(c(r, "Remarks"), c(r, "Quotation date") !== dayOf(c(r, "Quotation date")) ? `Date as written: ${c(r, "Quotation date")}` : null) });
      }
    }
    return p;
  }

  const subj = subject!;
  p.subjects.push(subj);
  if (sheetId === TRACKER.expansion) p.subjects.push("LINTU");
  const subjectOf = (id: string) => (sheetId === TRACKER.expansion && LINTU_ROWS.includes(id) ? "LINTU" : subj);

  const gm = tab("Gate Master");
  for (const r of gm?.slice(1) ?? []) {
    const code = textOf(r[0]), name = textOf(r[1]);
    if (!code || !name) continue;
    for (const s of sheetId === TRACKER.expansion ? [subj, "LINTU"] : [subj]) p.gates.push({ subject_code: s, gate_code: code, gate_name: name, covers: textOf(r[2]) });
  }
  const gateNames = new Map<string, string>(); // gates named only in the activity rows (Land Filling has no Gate Master)
  const ids = new Set<string>();

  const act = tab("Tracker", "Activities");
  if (act) {
    const c = cols(act[0]);
    for (const r of act.slice(1)) {
      const id = c(r, "Activity ID"), title = c(r, "Activity / Milestone", "Activity / milestone");
      if (!id || !title) {
        if (r.some((x) => x.trim())) skip("tracker row without activity id or title");
        continue;
      }
      const s = subjectOf(id);
      if (ids.has(`${s}|${id}`)) {
        skip("activity id repeated (first row kept)");
        continue;
      }
      ids.add(`${s}|${id}`);
      const gateText = c(r, "Gate", "Gate (auto)");
      const gate = gateOf(gateText, id);
      if (gate && !gm) gateNames.set(gate, gateText!);
      const st = actStatus(c(r, "Status"));
      p.activities.push({
        subject_code: s, activity_id: id, gate_code: gate, title,
        workstream: c(r, "Workstream"), department: c(r, "Department"), area: c(r, "Area / Zone", "Area"), priority: c(r, "Priority"),
        scope: c(r, "Scope / Immediate Next Step"), responsible: person(c(r, "Responsible Person")),
        vendor_agency: c(r, "Vendor / Agency", "Contractor / Vendor", "Contractor"),
        depends_on: (c(r, "Depends On (Activity ID)") ?? "").split(/[,;\s]+/).filter((x) => /^[A-Z]+\d*-?\d+$/i.test(x)),
        needs: c(r, "Needs (main blocker type)"),
        planned_start: dayOf(c(r, "Planned Start")), planned_finish: dayOf(c(r, "Planned Finish")),
        actual_start: dayOf(c(r, "Actual Start")), actual_finish: dayOf(c(r, "Actual Finish")),
        status: st.status, completed_qty: numberOf(c(r, "Completed Qty")), unit: c(r, "Unit"),
        blocker: c(r, "Blocker / Delay Reason", "Delay / Blocker Reason", "Blocker / clarification"),
        next_action: c(r, "Next Action"), next_action_due: dayOf(c(r, "Target Date for Next Action", "Next Action Due")),
        source_ref: c(r, "Source Ref (meeting topic)", "Source Ref"),
        remarks: join(st.note, c(r, "Remarks"), c(r, "Confirmed by Responsible Person?") ? `Confirmed by responsible person: ${c(r, "Confirmed by Responsible Person?")}` : null),
        last_meeting_update: c(r, "Last Meeting Update"),
      });
    }
  }
  for (const [code, name] of gateNames) p.gates.push({ subject_code: subj, gate_code: code, gate_name: name, covers: null });
  // A gate named in a row but missing from the Gate Master: the row keeps no gate (FK), not an invented gate.
  const gates = new Set(p.gates.map((g) => `${g.subject_code}|${g.gate_code}`));
  for (const a of p.activities) if (a.gate_code && !gates.has(`${a.subject_code}|${a.gate_code}`)) a.gate_code = null;

  // Drum cages: A, B, C, M stage rows → cage_work; meeting-born rows (MTG-n) → activity of subject CAGES.
  const cw = tab("Cage Work");
  if (cw) {
    const c = cols(cw[0]);
    for (const r of cw.slice(1)) {
      const id = c(r, "Cage ID");
      if (!id) continue;
      if (["A", "B", "C", "M"].includes(id)) {
        p.cageWork.push({ cage_id: id, stage: pick(CAGE_STAGE, c(r, "Stage"), "Other"), description: c(r, "Work Description"), contractor: c(r, "Contractor"), responsible: c(r, "Responsible Person"), start_date: dayOf(c(r, "Start Date")), target_date: dayOf(c(r, "Target Date")), status: pick(CAGE_STATUS, c(r, "Status"), "Not started"), done_date: dayOf(c(r, "Done Date")), remarks: c(r, "Remarks"), last_meeting_update: c(r, "Last Meeting Update") });
      } else {
        const st = actStatus(c(r, "Status"));
        if (ids.has(`CAGES|${id}`)) continue;
        ids.add(`CAGES|${id}`);
        p.activities.push({ subject_code: "CAGES", activity_id: id, gate_code: null, title: c(r, "Work Description") ?? id, workstream: c(r, "Stage"), vendor_agency: c(r, "Contractor"), responsible: person(c(r, "Responsible Person")), planned_start: dayOf(c(r, "Start Date")), planned_finish: dayOf(c(r, "Target Date")), actual_finish: dayOf(c(r, "Done Date")), status: st.status, remarks: join(st.note, c(r, "Remarks")), last_meeting_update: c(r, "Last Meeting Update"), depends_on: [] });
      }
    }
  }

  const ir = tab("Items Required", "Requirements");
  if (ir) {
    const c = cols(ir[0]);
    const used = new Set<string>();
    ir.slice(1).forEach((r, i) => {
      const item = c(r, "Item / Requirement", "Item / service");
      if (!item) return;
      const aid = c(r, "Linked Activity ID", "Related Activity ID", "Activity ID");
      const no = c(r, "Item No", "Item ID");
      let iid = no ?? aid ?? `R${i + 1}`;
      for (let n = 2; used.has(iid); n++) iid = `${no ?? aid ?? "R"}-${n}`;
      used.add(iid);
      const s = aid ? subjectOf(aid) : subj;
      p.items.push({ subject_code: s, item_id: iid, activity_id: aid && ids.has(`${s}|${aid}`) ? aid : null, item, specification: c(r, "Specification", "Suggested type & specification (Claude – to confirm)"), available_actual: c(r, "Available / actual (filled by plant)"), unit: c(r, "Unit"), required_qty: numberOf(c(r, "Required Qty")), available_qty: numberOf(c(r, "Available Qty")), confirmed_rate: numberOf(c(r, "Confirmed Rate Rs")), required_by: dayOf(c(r, "Required By")), procurement_status: c(r, "Procurement Status"), expected_arrival: dayOf(c(r, "Expected Arrival")), responsible: c(r, "Responsible Person"), vendor: c(r, "Vendor / Agency", "Vendor / Source", "Contractor"), remarks: c(r, "Remarks") });
    });
  }

  const mu = tab("Meeting Updates");
  for (const r of mu?.slice(1) ?? []) {
    const date = dayOf(r[0]), aid = textOf(r[1]), text = textOf(r[3]);
    if (!aid || !text) continue;
    if (!date) {
      skip("meeting update without a readable date");
      continue;
    }
    p.updates.push({ subject_code: subjectOf(aid), meeting_date: date, activity_id: aid, activity: textOf(r[2]), update_text: text, approve: /^true$/i.test(String(r[4] ?? "").trim()), approved_by: textOf(r[5]), applied_on: timeIn(r[6]) });
  }

  const qa = tab("Questions & Answers");
  if (qa) {
    const c = cols(qa[0]);
    for (const r of qa.slice(1)) {
      const q = c(r, "Question – type here", "Question");
      if (!q) continue;
      const aid = c(r, "Activity ID (optional)");
      p.questions.push({ subject_code: aid ? subjectOf(aid) : subj, asked_on: dayOf(c(r, "Date Asked")), asked_by: c(r, "Asked By"), activity_id: aid, question: q, answer: join(c(r, "Answer (filled by Claude)", "Answer (Claude)"), c(r, "Follow-up Answer (filled by Claude)", "Follow-up Answer (Claude)")), answered_on: dayOf(c(r, "Answered On")) });
    }
  }

  // Extruder "Discussion Notes": every discussion point is logged (discussion_note).
  const dn = tab("Discussion Notes");
  if (dn) {
    const c = cols(dn[0]);
    for (const r of dn.slice(1)) {
      const id = c(r, "Note ID"), date = dayOf(c(r, "Date")), what = c(r, "What was discussed / decided");
      if (!id || !what) continue;
      if (!date) {
        skip("discussion note without a readable date");
        continue;
      }
      const linked = (c(r, "Linked Activity / Item ID") ?? "").split(/[,;\s]+/).filter(Boolean);
      p.notes.push({ subject_code: subj, note_id: id, note_date: date, topic: c(r, "Topic"), linked_ids: linked, discussed: what, decision_status: c(r, "Decision status"), owner: c(r, "Owner"), next_step: c(r, "Next step"), source: c(r, "Source"), supersedes: /supersedes\s+(D\d+)/i.exec(what)?.[1] ?? null });
    }
  }

  const de = tab("Daily Entries");
  if (de) {
    const c = cols(de[0]);
    for (const r of de.slice(1)) {
      if (!r.some((x) => x.trim())) continue;
      const date = dayOf(c(r, "Date")), aid = c(r, "Activity ID"), qty = numberOf(c(r, "Quantity")), rate = numberOf(c(r, "Rate Rs per unit")), unit = c(r, "Unit"), material = c(r, "Material / service");
      if (!date || !aid || !ids.has(`LANDFILL|${aid}`) || qty === null || rate === null || !unit || !material || numberOf(unit) !== null) {
        skip("daily entry missing date, activity, material, quantity, unit or rate");
        continue;
      }
      p.lfEntries.push({ entry_date: date, activity_id: aid, material, cost_class: c(r, "Cost classification"), supplier: c(r, "Supplier / contractor"), vehicle_ref: c(r, "Vehicle / bill reference"), quantity: qty, unit, rate, freight: numberOf(c(r, "Separate freight Rs")) ?? 0, responsible: c(r, "Responsible Person"), evidence_link: c(r, "Evidence link"), remarks: c(r, "Remarks") });
    }
  }
  return p;
}

type Tx = Pick<PrismaClient, "$executeRawUnsafe">;
const load = (tx: Tx, sql: string, rows: unknown[]) => (rows.length ? tx.$executeRawUnsafe(sql, JSON.stringify(rows)) : Promise.resolve(0));

/** Replaces the rows of the subjects (and wall / cage tables) in the plan, in one transaction. */
export async function syncTrackers(db: PrismaClient, p: TrackerPlan, source: string) {
  const counts: Record<string, number> = {};
  await db.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`ALTER TABLE khg.meeting_update DISABLE TRIGGER USER`);
      const subj = JSON.stringify(p.subjects);
      const inSubj = `subject_code IN (SELECT jsonb_array_elements_text($1::jsonb))`;
      for (const t of ["discussion_note", "meeting_update", "question_answer", "lf_daily_entry", "item_required", "activity", "gate"]) await tx.$executeRawUnsafe(`DELETE FROM khg.${t} WHERE ${inSubj}`, subj);
      if (p.subjects.includes("CAGES")) await tx.$executeRawUnsafe(`DELETE FROM khg.cage_work`);
      if (p.wall) {
        await tx.$executeRawUnsafe(`DELETE FROM khg.wall_segment`);
        await tx.$executeRawUnsafe(`DELETE FROM khg.wall_quotation`);
      }
      await load(tx, `INSERT INTO khg.person (name, role) SELECT n, 'From a subject tracker' FROM jsonb_array_elements_text($1::jsonb) n ON CONFLICT (name) DO NOTHING`, p.persons);
      counts.gates = await load(tx, `INSERT INTO khg.gate SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, gate_code text, gate_name text, covers text) ON CONFLICT DO NOTHING`, p.gates);
      counts.activities = await load(
        tx,
        `INSERT INTO khg.activity (subject_code, activity_id, gate_code, title, workstream, department, area, priority, scope, responsible, vendor_agency, depends_on, needs, planned_start, planned_finish, actual_start, actual_finish, status, completed_qty, unit, blocker, next_action, next_action_due, source_ref, remarks, last_meeting_update)
         SELECT subject_code, activity_id, gate_code, title, workstream, department, area, priority, scope, responsible, vendor_agency, ARRAY(SELECT jsonb_array_elements_text(coalesce(depends_on, '[]'))), needs, planned_start, planned_finish, actual_start, actual_finish, status::khg.act_status_t, completed_qty, unit, blocker, next_action, next_action_due, source_ref, remarks, last_meeting_update
         FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, activity_id text, gate_code text, title text, workstream text, department text, area text, priority text, scope text, responsible text, vendor_agency text, depends_on jsonb, needs text, planned_start date, planned_finish date, actual_start date, actual_finish date, status text, completed_qty numeric, unit text, blocker text, next_action text, next_action_due date, source_ref text, remarks text, last_meeting_update text)`,
        p.activities,
      );
      counts.items = await load(
        tx,
        `INSERT INTO khg.item_required (subject_code, item_id, activity_id, item, specification, available_actual, unit, required_qty, available_qty, confirmed_rate, required_by, procurement_status, expected_arrival, responsible, vendor, remarks)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, item_id text, activity_id text, item text, specification text, available_actual text, unit text, required_qty numeric, available_qty numeric, confirmed_rate numeric, required_by date, procurement_status text, expected_arrival date, responsible text, vendor text, remarks text)`,
        p.items,
      );
      counts.meetingUpdates = await load(
        tx,
        `INSERT INTO khg.meeting_update (subject_code, meeting_date, activity_id, activity, update_text, approve, approved_by, applied_on)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, meeting_date date, activity_id text, activity text, update_text text, approve boolean, approved_by text, applied_on timestamptz)`,
        p.updates,
      );
      counts.questions = await load(
        tx,
        `INSERT INTO khg.question_answer (subject_code, asked_on, asked_by, activity_id, question, answer, answered_on)
         SELECT subject_code, coalesce(asked_on, current_date), asked_by, activity_id, question, answer, answered_on FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, asked_on date, asked_by text, activity_id text, question text, answer text, answered_on date)`,
        p.questions,
      );
      counts.discussionNotes = await load(
        tx,
        `INSERT INTO khg.discussion_note (subject_code, note_id, note_date, topic, linked_ids, discussed, decision_status, owner, next_step, source, supersedes)
         SELECT subject_code, note_id, note_date, topic, ARRAY(SELECT jsonb_array_elements_text(coalesce(linked_ids, '[]'))), discussed, decision_status, owner, next_step, source, supersedes
         FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, note_id text, note_date date, topic text, linked_ids jsonb, discussed text, decision_status text, owner text, next_step text, source text, supersedes text)
         ON CONFLICT DO NOTHING`,
        p.notes,
      );
      counts.lfDailyEntries = await load(
        tx,
        `INSERT INTO khg.lf_daily_entry (entry_date, activity_id, material, cost_class, supplier, vehicle_ref, quantity, unit, rate, freight, responsible, evidence_link, remarks)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(entry_date date, activity_id text, material text, cost_class text, supplier text, vehicle_ref text, quantity numeric, unit text, rate numeric, freight numeric, responsible text, evidence_link text, remarks text)`,
        p.lfEntries,
      );
      counts.cageWork = await load(
        tx,
        `INSERT INTO khg.cage_work (cage_id, stage, description, contractor, responsible, start_date, target_date, status, done_date, remarks, last_meeting_update)
         SELECT cage_id, stage::khg.cage_stage_t, description, contractor, responsible, start_date, target_date, status::khg.cage_status_t, done_date, remarks, last_meeting_update
         FROM jsonb_to_recordset($1::jsonb) AS x(cage_id text, stage text, description text, contractor text, responsible text, start_date date, target_date date, status text, done_date date, remarks text, last_meeting_update text)`,
        p.cageWork,
      );
      counts.wallSegments = await load(tx, `INSERT INTO khg.wall_segment SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(segment_no int, from_mark text, to_mark text, length_m numeric, height_m numeric, side text, wall_exists boolean, wall_type text, condition text, foundation_visible boolean, action text, photo_link text, remarks text)`, p.wallSegments);
      counts.wallQuotations = await load(
        tx,
        `INSERT INTO khg.wall_quotation (vendor, quotation_date, wall_type, length_m, amount, gst_included, validity_days, completion_days, file_link, remarks)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(vendor text, quotation_date date, wall_type text, length_m numeric, amount numeric, gst_included text, validity_days int, completion_days int, file_link text, remarks text)`,
        p.wallQuotes,
      );
      await tx.$executeRawUnsafe(`ALTER TABLE khg.meeting_update ENABLE TRIGGER USER`);
      await tx.$executeRawUnsafe(`INSERT INTO khg.sync_log (source, counts, skipped) VALUES ($1, $2::jsonb, $3::jsonb)`, source, JSON.stringify(counts), JSON.stringify(p.skipped));
    },
    { timeout: 120_000 },
  );
  return { counts, skipped: p.skipped };
}
