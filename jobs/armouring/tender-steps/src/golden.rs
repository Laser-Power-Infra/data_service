//! The old code's answers (golden/golden.json, made by golden/make.mjs) as the tests read them. Parsed with `J`, which keeps
//! each object's keys in JavaScript's order: serde_json's own Value would sort them.

use std::sync::LazyLock;

use crate::jsv::{Obj, J};

static GOLDEN: LazyLock<J> = LazyLock::new(|| J::parse(include_str!("../golden/golden.json")).expect("golden.json"));

/// `at("logistics.ready")`: the value under those keys.
pub fn at(path: &str) -> &'static J {
    path.split('.').fold(&*GOLDEN, |j, k| j.as_obj().and_then(|o| o.get(k)).unwrap_or_else(|| panic!("golden.json has no {path}")))
}

pub fn text(path: &str) -> &'static str {
    match at(path) {
        J::Str(s) => s,
        other => panic!("{path} is not text: {other:?}"),
    }
}

pub fn list(path: &str) -> &'static [J] {
    match at(path) {
        J::Arr(a) => a,
        other => panic!("{path} is not a list: {other:?}"),
    }
}

pub fn field<'a>(j: &'a J, k: &str) -> &'a J {
    j.as_obj().and_then(|o| o.get(k)).unwrap_or_else(|| panic!("no {k} in {j:?}"))
}

pub fn str_of(j: &J) -> &str {
    match j {
        J::Str(s) => s,
        other => panic!("not text: {other:?}"),
    }
}

/// null -> None, text -> Some(text).
pub fn opt_str(j: &J) -> Option<&str> {
    match j {
        J::Null => None,
        other => Some(str_of(other)),
    }
}

pub fn obj_of(j: &J) -> Obj {
    j.as_obj().cloned().unwrap_or_else(|| panic!("not an object: {j:?}"))
}

/// A list of objects (rows of a tab).
pub fn objs(j: &J) -> Vec<Obj> {
    match j {
        J::Arr(a) => a.iter().map(obj_of).collect(),
        other => panic!("not a list: {other:?}"),
    }
}

/// As serde_json's Value, for code that reads values by key only.
pub fn value(j: &J) -> serde_json::Value {
    serde_json::from_str(&j.stringify()).expect("valid json")
}
