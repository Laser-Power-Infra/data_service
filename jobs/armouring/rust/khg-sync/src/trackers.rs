//! The KHG subject trackers (Expansion, CCV Line Building, Extruder, Land Filling, Boundary Wall, Drum Storage Cage)
//! -> schema khg (gate, activity, item_required, meeting_update, question_answer, lf_daily_entry, wall_*, cage_work).
//! Rewritten from lib/khg/trackers.ts (planTracker, syncTrackers).

use std::collections::HashSet;
use std::sync::LazyLock;

use anyhow::{bail, ensure, Result};
use job_base::{js, json, Db};
use regex::Regex;

use crate::capital::load;
use crate::json::J;
use crate::parse::{month, number_of, re, starts_ci, text_of};
use crate::{obj, Grid};

type Row = Vec<String>;

/// The tracker sheets, in the order the old script reads them.
pub const TRACKER: [(&str, &str); 6] = [
    ("expansion", "1Z4slaGeYNXHO0glHS5lZZvkIzJuZLKemWgB5myIfvPo"),
    ("building", "1fH7tO6RNUlNsraVkMd5z3sPUEh-LzeY8e6n9QQYLDN8"),
    ("extruder", "1RJXMlI7NsO7Out5jFXDyEMMPJdDrGHeXm0ETG6DIkPI"),
    ("landfill", "1U_iSHSeLGB8F7cBdZ1k80p_9jenkPCBv91ea55My64o"),
    ("wall", "1NgEAbIgtXvXDNQ4e_A6eegPMLV5Ryb3gT8ZscOz8FoQ"),
    ("cages", "1gdGL6EyRxwMEH_vsffEFro1eByzE4yZP82EWYyXzI34"),
];

fn sheet(name: &str) -> &'static str {
    TRACKER.iter().find(|(n, _)| *n == name).map(|(_, id)| *id).unwrap_or("")
}

/// Which subject a tracker sheet fills. The wall sheet has no subject rows.
fn subject_of_sheet(sheet_id: &str) -> Option<&'static str> {
    let (name, _) = TRACKER.iter().find(|(_, id)| *id == sheet_id)?;
    Some(match *name {
        "expansion" => "EXPANSION",
        "building" => "LAYOUT",
        "extruder" => "EXTRUDER",
        "landfill" => "LANDFILL",
        "cages" => "CAGES",
        _ => "",
    })
}

/// The lean-to shed rows of the Expansion tracker.
const LINTU_ROWS: [&str; 3] = ["G3-01", "G3-02", "G4-02"];

static DAY_NAMED: LazyLock<Regex> = LazyLock::new(|| re(r"([0-9]{1,2})[- ]([A-Za-z]{3})[- ]?([0-9]{4}|[0-9]{2})(?-u:\b)"));
static DAY_DOTTED: LazyLock<Regex> = LazyLock::new(|| re(r"(?-u:\b)([0-9]{1,2})\.([0-9]{1,2})\.([0-9]{4})(?-u:\b)"));
static CLOCK: LazyLock<Regex> = LazyLock::new(|| re(r"(?-u:\b)([0-9]{1,2}):([0-9]{2})(?-u:\b)"));
static GATE_TEXT: LazyLock<Regex> = LazyLock::new(|| re(r"Gate ([0-9]+)"));
static GATE_ID: LazyLock<Regex> = LazyLock::new(|| re(r"^G([0-9]+)-"));
static LIST: LazyLock<Regex> = LazyLock::new(|| re(r"(?:[,;]|{S})+"));
static ACTIVITY_ID: LazyLock<Regex> = LazyLock::new(|| re(r"^[A-Za-z]+[0-9]*-?[0-9]+$"));
static SUPERSEDES: LazyLock<Regex> = LazyLock::new(|| re(r"(?i-u:supersedes){S}+([Dd][0-9]+)"));

/// A date as the trackers write it ("16-Sep-26", "22-Oct-2026", "23.11.2026", "21-Nov-2026 (recd 03-Dec)") -> "YYYY-MM-DD".
pub fn day_of(v: Option<&str>) -> Option<String> {
    let s = v.unwrap_or("");
    if let Some(m) = DAY_NAMED.captures(s) {
        if let Some(mon) = month(&m[2]) {
            let year = if m[3].len() == 2 { format!("20{}", &m[3]) } else { m[3].to_string() };
            return Some(format!("{year}-{mon}-{:0>2}", &m[1]));
        }
    }
    let m = DAY_DOTTED.captures(s)?;
    (1.0..=12.0).contains(&js::to_number(&m[2])).then(|| format!("{}-{:0>2}-{:0>2}", &m[3], &m[2], &m[1]))
}

/// The first "dd-Mon-yyyy hh:mm" in a note ("Applied 16-Nov-2026 15:50") as IST.
pub fn time_in(v: Option<&str>) -> Option<String> {
    let s = v.unwrap_or("");
    let d = day_of(Some(s))?;
    let clock = CLOCK.captures(s).map(|t| format!("{:0>2}:{}", &t[1], &t[2])).unwrap_or_else(|| "00:00".into());
    Some(format!("{d}T{clock}:00+05:30"))
}

const ACT_STATUS: [&str; 5] = ["Not Started", "In Progress", "Blocked", "On Hold", "Completed"];

/// Tracker status -> act_status_t; a word the database has no value for keeps "Not Started" and is noted in remarks.
pub fn act_status(v: Option<&str>) -> (&'static str, Option<String>) {
    let s = js::trim(v.unwrap_or(""));
    let hit = ACT_STATUS.iter().find(|x| x.to_lowercase() == s.to_lowercase()).copied().or_else(|| s.eq_ignore_ascii_case("done").then_some("Completed"));
    match hit {
        Some(status) => (status, None),
        None => (if starts_ci(s, "cancel") { "On Hold" } else { "Not Started" }, (!s.is_empty()).then(|| format!("Sheet status: {s}"))),
    }
}

const CAGE_STAGE: [&str; 7] = ["Material clearing", "Bed compaction", "Vertical post grouting", "Cage fabrication", "Paver block laying", "Paver block locking", "Other"];
const CAGE_STATUS: [&str; 4] = ["Not started", "In progress", "Done", "On hold"];

fn pick(vals: &[&'static str], v: Option<&str>, default: &'static str) -> &'static str {
    let s = js::trim(v.unwrap_or("")).to_lowercase();
    vals.iter().find(|x| x.to_lowercase() == s).copied().unwrap_or(default)
}

/// A tab's rows and, per row, where its first cell is not text (the old code calls trim() on cells: that stops on a null).
#[derive(Clone, Copy, Default)]
struct Tab<'a> {
    rows: &'a [Row],
    odd: &'a [Option<usize>],
}

impl<'a> std::ops::Deref for Tab<'a> {
    type Target = [Row];
    fn deref(&self) -> &[Row] {
        self.rows
    }
}

impl<'a> Tab<'a> {
    /// The rows under the header, each with the place of its first cell that is not text.
    fn body(self) -> impl Iterator<Item = (&'a Row, Option<usize>)> {
        self.rows.iter().zip(self.odd.iter().copied()).skip(1)
    }
}

/// Column lookup by header name: the cell under the first of the names the header has.
struct Cols(Vec<String>);

impl Cols {
    /// The old code reads the tab's first row without looking whether there is one: a tab with no rows at all stops the job.
    fn of(tab: Tab) -> Result<Cols> {
        match tab.rows.first() {
            Some(_) if tab.odd[0].is_some() => bail!("TypeError: x.trim is not a function"),
            Some(header) => Ok(Cols(header.iter().map(|x| js::trim(x).to_lowercase()).collect())),
            None => bail!("TypeError: Cannot read properties of undefined (reading 'map')"),
        }
    }

    fn get(&self, row: &Row, names: &[&str]) -> Option<String> {
        let i = names.iter().find_map(|n| self.0.iter().position(|h| *h == n.to_lowercase()))?;
        text_of(row.get(i).map(String::as_str))
    }
}

fn gate_of(gate: Option<&str>, id: &str) -> Option<String> {
    GATE_TEXT.captures(gate.unwrap_or("")).or_else(|| GATE_ID.captures(id)).map(|m| format!("G{}", &m[1]))
}

/// The parts that are there, joined with " · "; None when there is none.
fn join(parts: &[Option<String>]) -> Option<String> {
    Some(parts.iter().flatten().filter(|p| !p.is_empty()).cloned().collect::<Vec<_>>().join(" · ")).filter(|s| !s.is_empty())
}

/// `r.some((x) => x.trim())`: it stops at the first cell with text, so a cell that is not text counts only if none comes before.
fn any_text(r: &Row, odd: Option<usize>) -> Result<bool> {
    if r[..odd.unwrap_or(r.len())].iter().any(|x| !js::trim(x).is_empty()) {
        return Ok(true);
    }
    ensure!(odd.is_none(), "TypeError: x.trim is not a function");
    Ok(false)
}

#[derive(Default)]
pub struct TrackerPlan {
    pub subjects: Vec<String>,
    pub gates: Vec<J>,
    pub activities: Vec<J>,
    pub items: Vec<J>,
    pub updates: Vec<J>,
    pub questions: Vec<J>,
    pub notes: Vec<J>,
    pub lf_entries: Vec<J>,
    pub wall_segments: Vec<J>,
    pub wall_quotes: Vec<J>,
    pub cage_work: Vec<J>,
    pub persons: Vec<String>,
    pub wall: bool,
    pub skipped: J,
}

/// One tracker sheet's tabs -> rows for schema khg, added to `p`.
pub fn plan_tracker(sheet_id: &str, grids: &[Grid], p: &mut TrackerPlan) -> Result<()> {
    let tab = |names: &[&str]| grids.iter().find(|g| names.contains(&js::trim(&g.tab))).filter(|g| !g.rowless).map(|g| Tab { rows: &g.rows, odd: &g.odd });
    let Some(subj) = subject_of_sheet(sheet_id) else { return Ok(()) };

    if sheet_id == sheet("wall") {
        p.wall = true;
        if let Some(seg) = tab(&["Segment Survey"]) {
            let c = Cols::of(seg)?;
            for (r, odd) in seg.body() {
                let (Some(no), Some(len)) = (number_of(c.get(r, &["Segment No."]).as_deref()), number_of(c.get(r, &["Length (m)"]).as_deref())) else {
                    if any_text(r, odd)? {
                        p.skipped.count("wall segment without number or length");
                    }
                    continue;
                };
                let yes = |v: Option<String>| v.map(|v| starts_ci(&v, "y"));
                let action = c.get(r, &["Action"]).filter(|a| ["Keep as is", "Repair", "Demolish & rebuild", "New wall"].contains(&a.as_str()));
                p.wall_segments.push(obj! {
                    "segment_no": no, "from_mark": c.get(r, &["From (pillar / landmark)"]), "to_mark": c.get(r, &["To (pillar / landmark)"]), "length_m": len, "height_m": number_of(c.get(r, &["Height (m)"]).as_deref()),
                    "side": c.get(r, &["Side"]), "wall_exists": yes(c.get(r, &["Wall exists today?"])), "wall_type": c.get(r, &["Wall type"]), "condition": c.get(r, &["Condition"]),
                    "foundation_visible": yes(c.get(r, &["Foundation visible?"])), "action": action, "photo_link": c.get(r, &["Photo link"]), "remarks": c.get(r, &["Remarks"]),
                });
            }
        }
        if let Some(q) = tab(&["Quotations"]) {
            let c = Cols::of(q)?;
            for r in q.iter().skip(1) {
                let Some(vendor) = c.get(r, &["Vendor"]) else { continue };
                let int = |v: Option<String>| number_of(v.as_deref()).map(js::round);
                let written = c.get(r, &["Quotation date"]);
                let date = day_of(written.as_deref());
                let as_written = (written != date).then(|| format!("Date as written: {}", written.as_deref().unwrap_or("null")));
                p.wall_quotes.push(obj! {
                    "vendor": vendor, "quotation_date": date, "wall_type": c.get(r, &["Wall type"]), "length_m": number_of(c.get(r, &["Length quoted (m)"]).as_deref()),
                    "amount": number_of(c.get(r, &["Total amount (Rs)"]).as_deref()), "gst_included": c.get(r, &["GST included?"]), "validity_days": int(c.get(r, &["Validity (days)"])),
                    "completion_days": int(c.get(r, &["Completion time (days)"])), "file_link": c.get(r, &["Quotation file link"]), "remarks": join(&[c.get(r, &["Remarks"]), as_written]),
                });
            }
        }
        return Ok(());
    }

    let expansion = sheet_id == sheet("expansion");
    p.subjects.push(subj.to_string());
    if expansion {
        p.subjects.push("LINTU".into());
    }
    let subject_of = |id: &str| if expansion && LINTU_ROWS.contains(&id) { "LINTU" } else { subj };

    let gm = tab(&["Gate Master"]);
    for r in gm.unwrap_or_default().iter().skip(1) {
        let (Some(code), Some(name)) = (text_of(r.first().map(String::as_str)), text_of(r.get(1).map(String::as_str))) else { continue };
        for s in if expansion { vec![subj, "LINTU"] } else { vec![subj] } {
            p.gates.push(obj! { "subject_code": s, "gate_code": code.clone(), "gate_name": name.clone(), "covers": text_of(r.get(2).map(String::as_str)) });
        }
    }
    // gates named only in the activity rows (Land Filling has no Gate Master): code -> the text that named it
    let mut gate_names: Vec<(String, Option<String>)> = Vec::new();
    let mut ids: HashSet<String> = HashSet::new();

    if let Some(act) = tab(&["Tracker", "Activities"]) {
        let c = Cols::of(act)?;
        for (r, odd) in act.body() {
            let (Some(id), Some(title)) = (c.get(r, &["Activity ID"]), c.get(r, &["Activity / Milestone", "Activity / milestone"])) else {
                if any_text(r, odd)? {
                    p.skipped.count("tracker row without activity id or title");
                }
                continue;
            };
            let s = subject_of(&id);
            if !ids.insert(format!("{s}|{id}")) {
                p.skipped.count("activity id repeated (first row kept)");
                continue;
            }
            let gate_text = c.get(r, &["Gate", "Gate (auto)"]);
            let gate = gate_of(gate_text.as_deref(), &id);
            if let (Some(g), None) = (&gate, gm) {
                match gate_names.iter_mut().find(|(code, _)| code == g) {
                    Some(named) => named.1 = gate_text.clone(),
                    None => gate_names.push((g.clone(), gate_text.clone())),
                }
            }
            let (status, note) = act_status(c.get(r, &["Status"]).as_deref());
            let responsible = c.get(r, &["Responsible Person"]);
            if let Some(n) = responsible.as_ref().filter(|n| !p.persons.contains(n)) {
                p.persons.push(n.clone());
            }
            let depends_on: Vec<String> = LIST.split(&c.get(r, &["Depends On (Activity ID)"]).unwrap_or_default()).filter(|x| ACTIVITY_ID.is_match(x)).map(str::to_owned).collect();
            let confirmed = c.get(r, &["Confirmed by Responsible Person?"]).map(|x| format!("Confirmed by responsible person: {x}"));
            p.activities.push(obj! {
                "subject_code": s, "activity_id": id, "gate_code": gate, "title": title,
                "workstream": c.get(r, &["Workstream"]), "department": c.get(r, &["Department"]), "area": c.get(r, &["Area / Zone", "Area"]), "priority": c.get(r, &["Priority"]),
                "scope": c.get(r, &["Scope / Immediate Next Step"]), "responsible": responsible,
                "vendor_agency": c.get(r, &["Vendor / Agency", "Contractor / Vendor", "Contractor"]),
                "depends_on": depends_on,
                "needs": c.get(r, &["Needs (main blocker type)"]),
                "planned_start": day_of(c.get(r, &["Planned Start"]).as_deref()), "planned_finish": day_of(c.get(r, &["Planned Finish"]).as_deref()),
                "actual_start": day_of(c.get(r, &["Actual Start"]).as_deref()), "actual_finish": day_of(c.get(r, &["Actual Finish"]).as_deref()),
                "status": status, "completed_qty": number_of(c.get(r, &["Completed Qty"]).as_deref()), "unit": c.get(r, &["Unit"]),
                "blocker": c.get(r, &["Blocker / Delay Reason", "Delay / Blocker Reason", "Blocker / clarification"]),
                "next_action": c.get(r, &["Next Action"]), "next_action_due": day_of(c.get(r, &["Target Date for Next Action", "Next Action Due"]).as_deref()),
                "source_ref": c.get(r, &["Source Ref (meeting topic)", "Source Ref"]),
                "remarks": join(&[note, c.get(r, &["Remarks"]), confirmed]),
                "last_meeting_update": c.get(r, &["Last Meeting Update"]),
            });
        }
    }
    for (code, name) in gate_names {
        p.gates.push(obj! { "subject_code": subj, "gate_code": code, "gate_name": name, "covers": None::<String> });
    }
    // A gate named in a row but missing from the Gate Master: the row keeps no gate (FK), not an invented gate.
    let key = |row: &J, code: &str| format!("{}|{}", row.get("subject_code").str().unwrap_or(""), row.get(code).str().unwrap_or(""));
    let gates: HashSet<String> = p.gates.iter().map(|g| key(g, "gate_code")).collect();
    for a in p.activities.iter_mut() {
        if a.get("gate_code").str().is_some_and(|g| !g.is_empty()) && !gates.contains(&key(a, "gate_code")) {
            a.set("gate_code", J::Null);
        }
    }

    // Drum cages: A, B, C, M stage rows -> cage_work; meeting-born rows (MTG-n) -> activity of subject CAGES.
    if let Some(cw) = tab(&["Cage Work"]) {
        let c = Cols::of(cw)?;
        for r in cw.iter().skip(1) {
            let Some(id) = c.get(r, &["Cage ID"]) else { continue };
            if ["A", "B", "C", "M"].contains(&id.as_str()) {
                p.cage_work.push(obj! {
                    "cage_id": id, "stage": pick(&CAGE_STAGE, c.get(r, &["Stage"]).as_deref(), "Other"), "description": c.get(r, &["Work Description"]), "contractor": c.get(r, &["Contractor"]),
                    "responsible": c.get(r, &["Responsible Person"]), "start_date": day_of(c.get(r, &["Start Date"]).as_deref()), "target_date": day_of(c.get(r, &["Target Date"]).as_deref()),
                    "status": pick(&CAGE_STATUS, c.get(r, &["Status"]).as_deref(), "Not started"), "done_date": day_of(c.get(r, &["Done Date"]).as_deref()), "remarks": c.get(r, &["Remarks"]),
                    "last_meeting_update": c.get(r, &["Last Meeting Update"]),
                });
            } else {
                let (status, note) = act_status(c.get(r, &["Status"]).as_deref());
                if !ids.insert(format!("CAGES|{id}")) {
                    continue;
                }
                let responsible = c.get(r, &["Responsible Person"]);
                if let Some(n) = responsible.as_ref().filter(|n| !p.persons.contains(n)) {
                    p.persons.push(n.clone());
                }
                p.activities.push(obj! {
                    "subject_code": "CAGES", "activity_id": id.clone(), "gate_code": None::<String>, "title": c.get(r, &["Work Description"]).unwrap_or(id), "workstream": c.get(r, &["Stage"]),
                    "vendor_agency": c.get(r, &["Contractor"]), "responsible": responsible, "planned_start": day_of(c.get(r, &["Start Date"]).as_deref()),
                    "planned_finish": day_of(c.get(r, &["Target Date"]).as_deref()), "actual_finish": day_of(c.get(r, &["Done Date"]).as_deref()), "status": status,
                    "remarks": join(&[note, c.get(r, &["Remarks"])]), "last_meeting_update": c.get(r, &["Last Meeting Update"]), "depends_on": Vec::<String>::new(),
                });
            }
        }
    }

    if let Some(ir) = tab(&["Items Required", "Requirements"]) {
        let c = Cols::of(ir)?;
        let mut used: HashSet<String> = HashSet::new();
        for (i, r) in ir.iter().skip(1).enumerate() {
            let Some(item) = c.get(r, &["Item / Requirement", "Item / service"]) else { continue };
            let aid = c.get(r, &["Linked Activity ID", "Related Activity ID", "Activity ID"]);
            let no = c.get(r, &["Item No", "Item ID"]);
            let named = no.clone().or_else(|| aid.clone());
            let mut iid = named.clone().unwrap_or_else(|| format!("R{}", i + 1));
            let mut n = 2;
            while used.contains(&iid) {
                iid = format!("{}-{n}", named.as_deref().unwrap_or("R"));
                n += 1;
            }
            used.insert(iid.clone());
            let s = aid.as_deref().map(&subject_of).unwrap_or(subj);
            let linked = aid.filter(|aid| ids.contains(&format!("{s}|{aid}")));
            p.items.push(obj! {
                "subject_code": s, "item_id": iid, "activity_id": linked, "item": item,
                "specification": c.get(r, &["Specification", "Suggested type & specification (Claude – to confirm)"]), "available_actual": c.get(r, &["Available / actual (filled by plant)"]),
                "unit": c.get(r, &["Unit"]), "required_qty": number_of(c.get(r, &["Required Qty"]).as_deref()), "available_qty": number_of(c.get(r, &["Available Qty"]).as_deref()),
                "confirmed_rate": number_of(c.get(r, &["Confirmed Rate Rs"]).as_deref()), "required_by": day_of(c.get(r, &["Required By"]).as_deref()),
                "procurement_status": c.get(r, &["Procurement Status"]), "expected_arrival": day_of(c.get(r, &["Expected Arrival"]).as_deref()), "responsible": c.get(r, &["Responsible Person"]),
                "vendor": c.get(r, &["Vendor / Agency", "Vendor / Source", "Contractor"]), "remarks": c.get(r, &["Remarks"]),
            });
        }
    }

    for r in tab(&["Meeting Updates"]).unwrap_or_default().iter().skip(1) {
        let cell = |i: usize| r.get(i).map(String::as_str);
        let (Some(aid), Some(text)) = (text_of(cell(1)), text_of(cell(3))) else { continue };
        let Some(date) = day_of(cell(0)) else {
            p.skipped.count("meeting update without a readable date");
            continue;
        };
        p.updates.push(obj! {
            "subject_code": subject_of(&aid), "meeting_date": date, "activity_id": aid, "activity": text_of(cell(2)), "update_text": text,
            "approve": js::trim(cell(4).unwrap_or("")).eq_ignore_ascii_case("true"), "approved_by": text_of(cell(5)), "applied_on": time_in(cell(6)),
        });
    }

    if let Some(qa) = tab(&["Questions & Answers"]) {
        let c = Cols::of(qa)?;
        for r in qa.iter().skip(1) {
            let Some(q) = c.get(r, &["Question – type here", "Question"]) else { continue };
            let aid = c.get(r, &["Activity ID (optional)"]);
            p.questions.push(obj! {
                "subject_code": aid.as_deref().map(&subject_of).unwrap_or(subj), "asked_on": day_of(c.get(r, &["Date Asked"]).as_deref()), "asked_by": c.get(r, &["Asked By"]), "activity_id": aid, "question": q,
                "answer": join(&[c.get(r, &["Answer (filled by Claude)", "Answer (Claude)"]), c.get(r, &["Follow-up Answer (filled by Claude)", "Follow-up Answer (Claude)"])]),
                "answered_on": day_of(c.get(r, &["Answered On"]).as_deref()),
            });
        }
    }

    // Extruder "Discussion Notes": every discussion point is logged (discussion_note).
    if let Some(dn) = tab(&["Discussion Notes"]) {
        let c = Cols::of(dn)?;
        for r in dn.iter().skip(1) {
            let (id, date, what) = (c.get(r, &["Note ID"]), day_of(c.get(r, &["Date"]).as_deref()), c.get(r, &["What was discussed / decided"]));
            let (Some(id), Some(what)) = (id, what) else { continue };
            let Some(date) = date else {
                p.skipped.count("discussion note without a readable date");
                continue;
            };
            let linked: Vec<String> = LIST.split(&c.get(r, &["Linked Activity / Item ID"]).unwrap_or_default()).filter(|x| !x.is_empty()).map(str::to_owned).collect();
            let supersedes = SUPERSEDES.captures(&what).map(|m| m[1].to_string());
            p.notes.push(obj! {
                "subject_code": subj, "note_id": id, "note_date": date, "topic": c.get(r, &["Topic"]), "linked_ids": linked, "discussed": what, "decision_status": c.get(r, &["Decision status"]),
                "owner": c.get(r, &["Owner"]), "next_step": c.get(r, &["Next step"]), "source": c.get(r, &["Source"]), "supersedes": supersedes,
            });
        }
    }

    if let Some(de) = tab(&["Daily Entries"]) {
        let c = Cols::of(de)?;
        for (r, odd) in de.body() {
            if !any_text(r, odd)? {
                continue;
            }
            let (date, aid, unit, material) = (day_of(c.get(r, &["Date"]).as_deref()), c.get(r, &["Activity ID"]), c.get(r, &["Unit"]), c.get(r, &["Material / service"]));
            let (qty, rate) = (number_of(c.get(r, &["Quantity"]).as_deref()), number_of(c.get(r, &["Rate Rs per unit"]).as_deref()));
            let known = aid.as_ref().is_some_and(|aid| ids.contains(&format!("LANDFILL|{aid}")));
            let (Some(date), Some(aid), true, Some(qty), Some(rate), Some(unit), Some(material)) = (date, aid, known, qty, rate, unit.filter(|u| number_of(Some(u)).is_none()), material) else {
                p.skipped.count("daily entry missing date, activity, material, quantity, unit or rate");
                continue;
            };
            p.lf_entries.push(obj! {
                "entry_date": date, "activity_id": aid, "material": material, "cost_class": c.get(r, &["Cost classification"]), "supplier": c.get(r, &["Supplier / contractor"]),
                "vehicle_ref": c.get(r, &["Vehicle / bill reference"]), "quantity": qty, "unit": unit, "rate": rate, "freight": number_of(c.get(r, &["Separate freight Rs"]).as_deref()).unwrap_or(0.0),
                "responsible": c.get(r, &["Responsible Person"]), "evidence_link": c.get(r, &["Evidence link"]), "remarks": c.get(r, &["Remarks"]),
            });
        }
    }
    Ok(())
}

/// Replaces the rows of the subjects (and wall / cage tables) in the plan, in one transaction.
/// Returns what the old script prints: (counts, skipped).
pub async fn sync_trackers(db: &Db, p: &TrackerPlan, source: &str) -> Result<(J, J)> {
    db.begin().await?;
    let done = write(db, p, source).await;
    if done.is_err() {
        let _ = db.rollback().await;
    }
    let counts = done?;
    db.commit().await?;
    Ok((counts, p.skipped.clone()))
}

async fn write(db: &Db, p: &TrackerPlan, source: &str) -> Result<J> {
    let texts = |list: &[String]| list.iter().map(|s| J::from(s.as_str())).collect::<Vec<J>>();
    db.exec("ALTER TABLE khg.meeting_update DISABLE TRIGGER USER", &[]).await?;
    let subj = json!(J::Arr(texts(&p.subjects)).stringify());
    for t in ["discussion_note", "meeting_update", "question_answer", "lf_daily_entry", "item_required", "activity", "gate"] {
        db.exec(&format!("DELETE FROM khg.{t} WHERE subject_code IN (SELECT jsonb_array_elements_text($1::jsonb))"), std::slice::from_ref(&subj)).await?;
    }
    if p.subjects.iter().any(|s| s == "CAGES") {
        db.exec("DELETE FROM khg.cage_work", &[]).await?;
    }
    if p.wall {
        db.exec("DELETE FROM khg.wall_segment", &[]).await?;
        db.exec("DELETE FROM khg.wall_quotation", &[]).await?;
    }
    load(db, "INSERT INTO khg.person (name, role) SELECT n, 'From a subject tracker' FROM jsonb_array_elements_text($1::jsonb) n ON CONFLICT (name) DO NOTHING", &texts(&p.persons)).await?;
    let mut counts = J::Obj(vec![]);
    counts.set("gates", load(db, "INSERT INTO khg.gate SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, gate_code text, gate_name text, covers text) ON CONFLICT DO NOTHING", &p.gates).await? as f64);
    counts.set(
        "activities",
        load(
            db,
            "INSERT INTO khg.activity (subject_code, activity_id, gate_code, title, workstream, department, area, priority, scope, responsible, vendor_agency, depends_on, needs, planned_start, planned_finish, actual_start, actual_finish, status, completed_qty, unit, blocker, next_action, next_action_due, source_ref, remarks, last_meeting_update)
         SELECT subject_code, activity_id, gate_code, title, workstream, department, area, priority, scope, responsible, vendor_agency, ARRAY(SELECT jsonb_array_elements_text(coalesce(depends_on, '[]'))), needs, planned_start, planned_finish, actual_start, actual_finish, status::khg.act_status_t, completed_qty, unit, blocker, next_action, next_action_due, source_ref, remarks, last_meeting_update
         FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, activity_id text, gate_code text, title text, workstream text, department text, area text, priority text, scope text, responsible text, vendor_agency text, depends_on jsonb, needs text, planned_start date, planned_finish date, actual_start date, actual_finish date, status text, completed_qty numeric, unit text, blocker text, next_action text, next_action_due date, source_ref text, remarks text, last_meeting_update text)",
            &p.activities,
        )
        .await? as f64,
    );
    counts.set(
        "items",
        load(
            db,
            "INSERT INTO khg.item_required (subject_code, item_id, activity_id, item, specification, available_actual, unit, required_qty, available_qty, confirmed_rate, required_by, procurement_status, expected_arrival, responsible, vendor, remarks)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, item_id text, activity_id text, item text, specification text, available_actual text, unit text, required_qty numeric, available_qty numeric, confirmed_rate numeric, required_by date, procurement_status text, expected_arrival date, responsible text, vendor text, remarks text)",
            &p.items,
        )
        .await? as f64,
    );
    counts.set(
        "meetingUpdates",
        load(
            db,
            "INSERT INTO khg.meeting_update (subject_code, meeting_date, activity_id, activity, update_text, approve, approved_by, applied_on)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, meeting_date date, activity_id text, activity text, update_text text, approve boolean, approved_by text, applied_on timestamptz)",
            &p.updates,
        )
        .await? as f64,
    );
    counts.set(
        "questions",
        load(
            db,
            "INSERT INTO khg.question_answer (subject_code, asked_on, asked_by, activity_id, question, answer, answered_on)
         SELECT subject_code, coalesce(asked_on, current_date), asked_by, activity_id, question, answer, answered_on FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, asked_on date, asked_by text, activity_id text, question text, answer text, answered_on date)",
            &p.questions,
        )
        .await? as f64,
    );
    counts.set(
        "discussionNotes",
        load(
            db,
            "INSERT INTO khg.discussion_note (subject_code, note_id, note_date, topic, linked_ids, discussed, decision_status, owner, next_step, source, supersedes)
         SELECT subject_code, note_id, note_date, topic, ARRAY(SELECT jsonb_array_elements_text(coalesce(linked_ids, '[]'))), discussed, decision_status, owner, next_step, source, supersedes
         FROM jsonb_to_recordset($1::jsonb) AS x(subject_code text, note_id text, note_date date, topic text, linked_ids jsonb, discussed text, decision_status text, owner text, next_step text, source text, supersedes text)
         ON CONFLICT DO NOTHING",
            &p.notes,
        )
        .await? as f64,
    );
    counts.set(
        "lfDailyEntries",
        load(
            db,
            "INSERT INTO khg.lf_daily_entry (entry_date, activity_id, material, cost_class, supplier, vehicle_ref, quantity, unit, rate, freight, responsible, evidence_link, remarks)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(entry_date date, activity_id text, material text, cost_class text, supplier text, vehicle_ref text, quantity numeric, unit text, rate numeric, freight numeric, responsible text, evidence_link text, remarks text)",
            &p.lf_entries,
        )
        .await? as f64,
    );
    counts.set(
        "cageWork",
        load(
            db,
            "INSERT INTO khg.cage_work (cage_id, stage, description, contractor, responsible, start_date, target_date, status, done_date, remarks, last_meeting_update)
         SELECT cage_id, stage::khg.cage_stage_t, description, contractor, responsible, start_date, target_date, status::khg.cage_status_t, done_date, remarks, last_meeting_update
         FROM jsonb_to_recordset($1::jsonb) AS x(cage_id text, stage text, description text, contractor text, responsible text, start_date date, target_date date, status text, done_date date, remarks text, last_meeting_update text)",
            &p.cage_work,
        )
        .await? as f64,
    );
    counts.set("wallSegments", load(db, "INSERT INTO khg.wall_segment SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(segment_no int, from_mark text, to_mark text, length_m numeric, height_m numeric, side text, wall_exists boolean, wall_type text, condition text, foundation_visible boolean, action text, photo_link text, remarks text)", &p.wall_segments).await? as f64);
    counts.set(
        "wallQuotations",
        load(
            db,
            "INSERT INTO khg.wall_quotation (vendor, quotation_date, wall_type, length_m, amount, gst_included, validity_days, completion_days, file_link, remarks)
         SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(vendor text, quotation_date date, wall_type text, length_m numeric, amount numeric, gst_included text, validity_days int, completion_days int, file_link text, remarks text)",
            &p.wall_quotes,
        )
        .await? as f64,
    );
    db.exec("ALTER TABLE khg.meeting_update ENABLE TRIGGER USER", &[]).await?;
    db.exec("INSERT INTO khg.sync_log (source, counts, skipped) VALUES ($1, $2::jsonb, $3::jsonb)", &[json!(source), json!(counts.stringify()), json!(p.skipped.stringify())]).await?;
    Ok(counts)
}
