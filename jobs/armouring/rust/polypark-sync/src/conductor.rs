//! The Poly Park conductor machine rules and the open conductor jobs: lib/dhulagori/conductor-rules.ts (`readJob`,
//! `ruleHit`, `routeJobs`, `polyParkConductorJobs`, `storeConductorJobs`, `latestConductorRules`).

use std::{collections::HashSet, sync::LazyLock};

use anyhow::{anyhow, bail, Result};
use job_base::{js, json, Db, Value};
use regex::Regex;

use crate::{
    club::PP_SERIES,
    sfg::{row_stage, Clone},
    util::{cmp16, group_by, opt, r3, re, rei, text},
};

/// Settings key of the open Poly Park conductor jobs.
const PP_CONDUCTOR_JOBS: &str = "pp_conductor_jobs";
/// prisma/data/polypark_conductor_rules_v1.json: version 1, loaded once when the table is empty.
const SEED: &str = include_str!("../../../prisma/data/polypark_conductor_rules_v1.json");

const CONFIRM: &str = "MACHINE TO CONFIRM";
const NO_STRANDS: &str = "STRANDS NOT IN BOM";
const NO_SIZE: &str = "SIZE NOT IN BOM";
const NO_RULE: &str = "NO RULE - MD TO GIVE";

static HT_POWER: LazyLock<Regex> = LazyLock::new(|| re("HT POWER CABLE"));
static COVERED: LazyLock<Regex> = LazyLock::new(|| re("COVERED CONDUCTOR"));
static ACSR: LazyLock<Regex> = LazyLock::new(|| rei(r"^ACSR\b"));
static AAAC: LazyLock<Regex> = LazyLock::new(|| rei(r"^AAAC\b"));
static AAC: LazyLock<Regex> = LazyLock::new(|| rei(r"^AAC\b"));
static ABC: LazyLock<Regex> = LazyLock::new(|| re("ABC"));
static CONTROL: LazyLock<Regex> = LazyLock::new(|| re("CONTROL"));
static POWER: LazyLock<Regex> = LazyLock::new(|| re("POWER CABLE"));
static STRANDS: LazyLock<Regex> = LazyLock::new(|| rei(r"^(\d+)\s*STRANDS?$"));
static SIZE: LazyLock<Regex> = LazyLock::new(|| rei(r"(\d+(?:\.\d+)?)\s*SQ\.?\s*MM"));

/// One open conductor job, with what ERP says about it (None = not given).
#[derive(Clone)]
pub struct Job {
    prod_order: String,
    item: String,
    fg_type: Option<String>,
    item_type: &'static str,
    strands: Option<f64>,
    sqmm: Option<f64>,
    balance: f64,
    unit: String,
}

impl Job {
    pub(crate) fn json(&self) -> Value {
        json!({ "prodOrder": self.prod_order, "item": self.item, "fgType": self.fg_type, "itemType": self.item_type, "strands": self.strands, "sqmm": self.sqmm, "balance": self.balance, "unit": self.unit })
    }
}

/// Item type, strands and size of a conductor line as written in ERP; nothing is worked out from anything else.
fn read_job(prod_order: String, sfg_item: &str, fg_type: Option<String>, sfg_level4: Option<&str>, balance: f64, unit: String) -> Job {
    let fg = fg_type.as_deref().unwrap_or("").to_uppercase();
    let item = js::trim(sfg_item).to_string();
    let item_type = if HT_POWER.is_match(&fg) {
        "HT_POWER_CABLE"
    } else if COVERED.is_match(&fg) {
        "COVERED_CONDUCTOR"
    } else if ACSR.is_match(&item) {
        "ACSR"
    } else if AAAC.is_match(&item) {
        "AAAC"
    } else if AAC.is_match(&item) {
        "AAC"
    } else if ABC.is_match(&fg) {
        "AB_CABLE"
    } else if CONTROL.is_match(&fg) {
        "CONTROL_CABLE"
    } else if POWER.is_match(&fg) {
        "LT_POWER_CABLE"
    } else {
        "OTHER"
    };
    let strands = STRANDS.captures(js::trim(sfg_level4.unwrap_or(""))).map(|m| js::to_number(&m[1]));
    let sqmm = SIZE.captures(&item).map(|m| js::to_number(&m[1]));
    Job { prod_order, item, fg_type, item_type, strands, sqmm, balance, unit }
}

/// Open conductor lines of Poly Park production orders in the SFG feed (balance = net - done, 0.05 cut-off).
pub fn poly_park_conductor_jobs(c: &Clone) -> Result<Vec<Job>> {
    let mut seen: HashSet<String> = HashSet::new();
    let mut jobs: Vec<Job> = Vec::new();
    for r in &c.feed {
        if !text(&r["PORD_NO"]).starts_with(PP_SERIES) || row_stage(r) != "CONDUCTOR" {
            continue;
        }
        let net = js::number(&r["SFG_NET_ORD_QTY"]);
        let net = if net.is_nan() { 0.0 } else { net }; // `Number(x) || 0`
        let bal = net - c.done_of(r)?;
        if bal <= 0.05 {
            continue;
        }
        if !seen.insert(format!("{}|{}", text(&r["PORD_NO"]), text(&r["SFG_CODE"]))) {
            continue;
        }
        let unit = text(&r["SFG_UM"]).to_lowercase();
        let level4 = opt(&r["SFG_LEVEL_4_NAME"]);
        jobs.push(read_job(text(&r["PORD_NO"]), &text(&r["SFG_NAME"]), opt(&r["FG_LEVEL_4_NAME"]), level4.as_deref(), r3(bal), if unit.is_empty() { "km".into() } else { unit }));
    }
    jobs.sort_by(|a, b| cmp16(&a.prod_order, &b.prod_order));
    Ok(jobs)
}

pub async fn store_conductor_jobs(db: &Db, jobs: &[Job], pulled_at: &str) -> Result<()> {
    let value = json!({ "pulledAt": pulled_at, "jobs": jobs.iter().map(Job::json).collect::<Vec<_>>() });
    let description = "Open Poly Park conductor jobs from the SFG feed (item type, strands, size as ERP gives them)";
    db.upsert("settings", json!({ "key": PP_CONDUCTOR_JOBS }), json!({ "key": PP_CONDUCTOR_JOBS, "value": value, "description": description, "updated_by": "sync" }), json!({ "value": value, "updated_by": "sync" })).await?;
    Ok(())
}

struct Rule {
    machine: String,
    priority: f64,
    item_type: Vec<String>,
    strands: (Option<f64>, Option<f64>),
    sqmm: (Option<f64>, Option<f64>),
    always: bool,
}

pub struct RuleSet {
    rules: Vec<Rule>,
    /// (sqmm, machines in order)
    tie_breaks: Vec<(f64, Vec<String>)>,
}

/// The rule set as the old code's zod schema reads it: a value of the wrong shape fails the job.
pub(crate) fn read_rule_set(rules: &Value, tie_breaks: &Value) -> Result<RuleSet> {
    let bad = || anyhow!("The stored conductor rule set is not in the expected shape");
    let limit = |v: &Value| match v {
        Value::Null => Ok(None),
        Value::Number(n) if n.as_f64().is_some_and(|f| f >= 0.0) => Ok(n.as_f64()),
        _ => Err(bad()),
    };
    let list = |v: &Value, min: usize| -> Result<Vec<String>> {
        let items = v.as_array().ok_or_else(bad)?;
        if items.len() < min || items.iter().any(|x| x.as_str().is_none_or(str::is_empty)) {
            return Err(bad());
        }
        Ok(items.iter().filter_map(|x| x.as_str().map(str::to_owned)).collect())
    };
    let rules = rules.as_array().filter(|a| !a.is_empty()).ok_or_else(bad)?;
    let mut out = Vec::new();
    for r in rules {
        let priority = r["priority"].as_f64().filter(|p| p.fract() == 0.0 && *p >= 1.0).ok_or_else(bad)?;
        let condition = r["condition"].as_str().filter(|c| ["always", "only_when_machine_free_after_priority_1"].contains(c)).ok_or_else(bad)?;
        out.push(Rule {
            machine: r["machine"].as_str().filter(|m| !m.is_empty()).ok_or_else(bad)?.to_string(),
            priority,
            item_type: list(&r["item_type"], 1)?,
            strands: (limit(&r["strands_min"])?, limit(&r["strands_max"])?),
            sqmm: (limit(&r["sqmm_min"])?, limit(&r["sqmm_max"])?),
            always: condition == "always",
        });
    }
    let mut ties = Vec::new();
    for t in tie_breaks.as_array().ok_or_else(bad)? {
        if t["text"].as_str().is_none() {
            return Err(bad());
        }
        ties.push((t["sqmm"].as_f64().filter(|s| *s > 0.0).ok_or_else(bad)?, list(&t["order"], 2)?));
    }
    Ok(RuleSet { rules: out, tie_breaks: ties })
}

/// The rule set in force (newest version); version 1 (MD, 09-Dec-26) is loaded once. In a dry run that load is only
/// reported, so the read after it finds nothing and the old code fails on it; so does this.
pub async fn latest_conductor_rules(db: &Db) -> Result<RuleSet> {
    let sql = format!("select rules, tie_breaks from {} order by version desc limit 1", db.t("conductor_rule_sets"));
    let mut row = db.one(&sql, &[]).await?;
    if row.is_none() {
        let seed: Value = serde_json::from_str(SEED)?;
        let data = json!({
            "version": seed["version"], "rules": seed["rules"], "tie_breaks": seed["tieBreaks"], "open_points": seed["openPoints"],
            "approved_on": js::day_iso(js::text(&seed["approvedOn"]).as_str()).ok_or_else(|| anyhow!("Invalid time value"))?,
            "approved_by": "MD", "note": seed["note"], "saved_by": "polypark_conductor_rules_v1.json",
        });
        db.create_many("conductor_rule_sets", vec![data], true).await?;
        row = db.one(&sql, &[]).await?;
    }
    let Some(row) = row else { bail!("Cannot read properties of null (reading 'rules')") };
    read_rule_set(&row["rules"], &row["tie_breaks"])
}

#[derive(PartialEq, Clone, Copy)]
enum Hit {
    Yes,
    No,
    Strands,
    Size,
}

/// Does the rule match? Strands / Size: it depends on a value ERP does not give.
fn rule_hit(r: &Rule, j: &Job) -> Hit {
    if !r.item_type.iter().any(|t| t == "ANY" || t == j.item_type) {
        return Hit::No;
    }
    let inside = |v: Option<f64>, (lo, hi): (Option<f64>, Option<f64>), missing: Hit| {
        if lo.is_none() && hi.is_none() {
            return Hit::Yes;
        }
        let Some(v) = v else { return missing };
        if lo.is_none_or(|lo| v >= lo) && hi.is_none_or(|hi| v <= hi) {
            Hit::Yes
        } else {
            Hit::No
        }
    };
    let s = inside(j.sqmm, r.sqmm, Hit::Size);
    if s == Hit::No {
        return Hit::No;
    }
    let t = inside(j.strands, r.strands, Hit::Strands);
    if t == Hit::No {
        return Hit::No;
    }
    if s != Hit::Yes {
        s
    } else {
        t
    }
}

/// The machine or the code of every job (what the old code's `j.machine ?? j.code ?? "?"` names). MST-1 counts as busy
/// when any job has a sure priority-1 match on it.
pub fn route_jobs(jobs: &[Job], set: &RuleSet) -> Vec<String> {
    let mst1_busy = jobs.iter().any(|j| j.balance > 0.0 && set.rules.iter().any(|r| r.priority == 1.0 && r.machine == "MST-1" && rule_hit(r, j) == Hit::Yes));
    jobs.iter()
        .map(|j| {
            let hits: Vec<(&Rule, Hit)> = set.rules.iter().filter(|r| r.always || !mst1_busy).map(|r| (r, rule_hit(r, j))).collect();
            let mut allowed: Vec<&str> = Vec::new();
            for (r, h) in &hits {
                if *h == Hit::Yes && !allowed.contains(&r.machine.as_str()) {
                    allowed.push(&r.machine);
                }
            }
            if j.sqmm.is_none() && hits.iter().any(|h| h.1 == Hit::Size) {
                return NO_SIZE.to_string();
            }
            if j.strands.is_none() && hits.iter().any(|h| h.1 == Hit::Strands) {
                return NO_STRANDS.to_string();
            }
            match allowed.len() {
                0 => NO_RULE.to_string(),
                1 => allowed[0].to_string(),
                _ => match set.tie_breaks.iter().find(|t| Some(t.0) == j.sqmm && allowed.iter().all(|m| t.1.iter().any(|o| o == m))) {
                    Some(t) => t.1.iter().find(|m| allowed.contains(&m.as_str())).cloned().unwrap_or_default(),
                    None => CONFIRM.to_string(),
                },
            }
        })
        .collect()
}

/// `Object.fromEntries([...Map.groupBy(routed, ...)].map(([k, v]) => [k, v.length]))`.
pub fn by_code(routed: Vec<String>) -> Value {
    Value::Object(group_by(routed, |k| k.clone()).into_iter().map(|(k, v)| (k, json!(v.len()))).collect())
}
