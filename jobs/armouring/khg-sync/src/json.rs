//! JSON as JavaScript writes it. The old script binds its rows to SQL as `JSON.stringify(rows)`, and that text is in the
//! dry-run report: keys must come in the order the old code set them (serde_json would sort them), numbers as
//! JavaScript spells them.

use job_base::js;

#[derive(Clone, Debug, PartialEq)]
pub enum J {
    Null,
    Bool(bool),
    Num(f64),
    Str(String),
    Arr(Vec<J>),
    Obj(Vec<(String, J)>),
}

/// `{}`: where the old code starts its counters and its `attrs`.
impl Default for J {
    fn default() -> J {
        J::Obj(vec![])
    }
}

/// `obj! { "a": 1.0, "b": some_option }`: an object with its keys in this order.
#[macro_export]
macro_rules! obj {
    ($($k:literal: $v:expr),* $(,)?) => { $crate::json::J::Obj(vec![$(($k.to_string(), $crate::json::J::from($v))),*]) };
}

impl From<&str> for J {
    fn from(s: &str) -> J {
        J::Str(s.to_string())
    }
}
impl From<String> for J {
    fn from(s: String) -> J {
        J::Str(s)
    }
}
impl From<f64> for J {
    fn from(n: f64) -> J {
        J::Num(n)
    }
}
impl From<usize> for J {
    fn from(n: usize) -> J {
        J::Num(n as f64)
    }
}
impl From<bool> for J {
    fn from(b: bool) -> J {
        J::Bool(b)
    }
}
impl<T: Into<J>> From<Option<T>> for J {
    fn from(v: Option<T>) -> J {
        v.map(Into::into).unwrap_or(J::Null)
    }
}
impl<T: Into<J>> From<Vec<T>> for J {
    fn from(v: Vec<T>) -> J {
        J::Arr(v.into_iter().map(Into::into).collect())
    }
}

/// "0", "7", "2026": a key JavaScript lists before the others, in number order ("007" and "1.5" are plain keys).
fn index(key: &str) -> Option<u32> {
    let plain = key == "0" || (!key.starts_with('0') && !key.is_empty() && key.bytes().all(|b| b.is_ascii_digit()));
    key.parse().ok().filter(|n| plain && *n != u32::MAX)
}

impl J {
    /// `o[key]`; null when the key is not there.
    pub fn get(&self, key: &str) -> &J {
        match self {
            J::Obj(o) => o.iter().find(|(k, _)| k == key).map(|(_, v)| v).unwrap_or(&J::Null),
            _ => &J::Null,
        }
    }

    /// `o[key] = v`: a key already there keeps its place.
    pub fn set(&mut self, key: &str, v: impl Into<J>) {
        if let J::Obj(o) = self {
            match o.iter_mut().find(|(k, _)| k == key) {
                Some(slot) => slot.1 = v.into(),
                None => o.push((key.to_string(), v.into())),
            }
        }
    }

    pub fn str(&self) -> Option<&str> {
        match self {
            J::Str(s) => Some(s),
            _ => None,
        }
    }

    /// `o[why] = (o[why] ?? 0) + 1`.
    pub fn count(&mut self, why: &str) {
        let n = match self.get(why) {
            J::Num(n) => *n,
            _ => 0.0,
        };
        self.set(why, n + 1.0);
    }

    /// `JSON.stringify(x)`.
    pub fn stringify(&self) -> String {
        match self {
            J::Null => "null".into(),
            J::Bool(b) => b.to_string(),
            J::Num(n) if n.is_finite() => js::num_str(*n),
            J::Num(_) => "null".into(),
            J::Str(s) => serde_json::to_string(s).unwrap_or_default(),
            J::Arr(a) => format!("[{}]", a.iter().map(J::stringify).collect::<Vec<_>>().join(",")),
            J::Obj(o) => {
                let mut keys: Vec<&(String, J)> = o.iter().collect();
                keys.sort_by_key(|(k, _)| (index(k).is_none(), index(k)));
                format!("{{{}}}", keys.iter().map(|(k, v)| format!("{}:{}", serde_json::to_string(k).unwrap_or_default(), v.stringify())).collect::<Vec<_>>().join(","))
            }
        }
    }

    /// The same value for `say!`, where the order of keys does not count.
    pub fn value(&self) -> serde_json::Value {
        serde_json::from_str(&self.stringify()).unwrap_or(serde_json::Value::Null)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn written_as_json_stringify_writes_it() {
        // node -e 'const o={b:1,a:null,"10":"x","2":[1.5,true,1e21],"007":"é\n\u0001\""};o.b=2;console.log(JSON.stringify(o))'
        let mut o = obj! { "b": 1.0, "a": None::<String>, "10": "x", "2": J::Arr(vec![J::Num(1.5), J::Bool(true), J::Num(1e21)]), "007": "é\n\u{1}\"" };
        o.set("b", 2.0);
        assert_eq!(o.stringify(), r#"{"2":[1.5,true,1e+21],"10":"x","b":2,"a":null,"007":"é\n\u0001\""}"#);
        o.count("b");
        o.count("new");
        assert_eq!(o.get("b"), &J::Num(3.0));
        assert_eq!(o.value()["new"], 1);
    }
}
