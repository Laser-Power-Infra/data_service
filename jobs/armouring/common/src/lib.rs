//! What armouring's Rust jobs share: its database, its plants, the SFG Data API and its Google account.
//! Rewritten from armouring-dashboard lib/db.ts, lib/plants.ts, lib/dhulagori/source.ts and lib/sheets/client.ts.

use anyhow::{anyhow, bail, Result};
use job_base::{google::Google, js, Db, Value};
pub mod party_contacts;

/// Columns Prisma fills by itself, per table (made by vendor.sh from prisma/schema.prisma).
pub const SCHEMA_MAP: &str = include_str!("../schema-map.json");

/// The app's database (DATABASE_URL), on Kharagpur's tables: lib/db.ts `db`.
pub async fn db() -> Result<Db> {
    Db::from_env("DATABASE_URL", SCHEMA_MAP).await
}

/// lib/plants.ts PLANTS, in its order.
pub const PLANTS: [&str; 2] = ["kgp", "dhulagori"];

/// The Postgres schema a plant keeps its tables in: lib/db.ts `dbFor(plant)` is `db.in_schema(plant_schema(plant))`.
pub fn plant_schema(plant: &str) -> Option<&'static str> {
    (plant == "dhulagori").then_some("dhulagori")
}

/// The account lib/sheets/client.ts reads sheets with (GOOGLE_SERVICE_ACCOUNT_EMAIL / _KEY), read only.
pub async fn sheets() -> Result<Google> {
    let (email, key) = (std::env::var("GOOGLE_SERVICE_ACCOUNT_EMAIL").unwrap_or_default(), std::env::var("GOOGLE_SERVICE_ACCOUNT_KEY").unwrap_or_default());
    if email.is_empty() || key.is_empty() {
        bail!("GOOGLE_SERVICE_ACCOUNT_EMAIL / GOOGLE_SERVICE_ACCOUNT_KEY not set");
    }
    Google::service_account(&email, &key, &[job_base::google::SHEETS_READ, job_base::google::DRIVE_META_READ], None).await
}

/// The SFG Data API on the office LAN (read only): lib/dhulagori/source.ts.
pub mod sfg {
    use super::*;

    const PAGE: usize = 50_000;
    pub const ERP_TABLE: &str = "oracle_817039f9"; // Oracle: STK_MOVEMENT_FY
    pub const ITEM_TABLE: &str = "oracle_86dca7b4"; // Oracle: PPT_ITEM_MAST
    pub const GRID_TABLE: &str = "grid_production";

    /// SFG_DATA_API_URL with a slash at its end.
    pub fn base() -> Result<String> {
        let url = std::env::var("SFG_DATA_API_URL").ok().filter(|u| !u.is_empty()).ok_or_else(|| anyhow!("SFG_DATA_API_URL is not set"))?;
        Ok(if url.ends_with('/') { url } else { format!("{url}/") })
    }

    /// Every row of one table, page by page. A row is a JSON object of column -> text or null.
    pub async fn read_table(table: &str) -> Result<Vec<Value>> {
        let (http, base, key) = (job_base::http(), base()?, std::env::var("SFG_DATA_API_KEY").ok().filter(|k| !k.is_empty()));
        let mut out = Vec::new();
        for offset in (0..).step_by(PAGE) {
            let mut req = http.get(format!("{base}{table}?limit={PAGE}&offset={offset}"));
            if let Some(k) = &key {
                req = req.header("x-api-key", k);
            }
            let res = req.send().await.map_err(|e| anyhow!("{table}: {e}"))?;
            if !res.status().is_success() {
                bail!("{table}: HTTP {}", res.status().as_u16());
            }
            let Value::Array(page) = res.json::<Value>().await.map_err(|e| anyhow!("{table}: {e}"))? else { bail!("{table}: not a list of rows") };
            let last = page.len() < PAGE;
            out.extend(page);
            if last {
                break;
            }
        }
        Ok(out)
    }

    /// As `read_table`, but a row keeps only the columns in `cols`: the rest of each row is skipped while the page is read, so it
    /// is never allocated. A row that is not an object is kept as it is. Use it when the job names the columns it reads.
    pub async fn read_table_cols(table: &str, cols: &[&str]) -> Result<Vec<Value>> {
        let (http, base, key) = (job_base::http(), base()?, std::env::var("SFG_DATA_API_KEY").ok().filter(|k| !k.is_empty()));
        let mut out = Vec::new();
        for offset in (0..).step_by(PAGE) {
            let mut req = http.get(format!("{base}{table}?limit={PAGE}&offset={offset}"));
            if let Some(k) = &key {
                req = req.header("x-api-key", k);
            }
            let res = req.send().await.map_err(|e| anyhow!("{table}: {e}"))?;
            if !res.status().is_success() {
                bail!("{table}: HTTP {}", res.status().as_u16());
            }
            let body = res.bytes().await.map_err(|e| anyhow!("{table}: {e}"))?;
            let mut de = serde_json::Deserializer::from_slice(&body);
            let page = match serde::de::DeserializeSeed::deserialize(PageSeed(cols), &mut de) {
                Ok(Some(page)) => page,
                Ok(None) => bail!("{table}: not a list of rows"),
                Err(e) => bail!("{table}: {e}"),
            };
            let last = page.len() < PAGE;
            out.extend(page);
            if last {
                break;
            }
        }
        Ok(out)
    }

    /// A page: Some(rows) when it is a JSON array, None for any other JSON value.
    pub(super) struct PageSeed<'a>(pub(super) &'a [&'a str]);
    impl<'de> serde::de::DeserializeSeed<'de> for PageSeed<'_> {
        type Value = Option<Vec<Value>>;
        fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> std::result::Result<Self::Value, D::Error> {
            struct V<'a>(&'a [&'a str]);
            impl<'de> serde::de::Visitor<'de> for V<'_> {
                type Value = Option<Vec<Value>>;
                fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                    f.write_str("a list of rows")
                }
                fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Self::Value, A::Error> {
                    let mut rows = Vec::with_capacity(seq.size_hint().unwrap_or(0).min(100_000));
                    while let Some(row) = seq.next_element_seed(RowSeed(self.0))? {
                        rows.push(row);
                    }
                    Ok(Some(rows))
                }
                // any other JSON value is "not a list": read it and report None
                fn visit_map<A: serde::de::MapAccess<'de>>(self, mut m: A) -> std::result::Result<Self::Value, A::Error> {
                    while m.next_entry::<serde::de::IgnoredAny, serde::de::IgnoredAny>()?.is_some() {}
                    Ok(None)
                }
                fn visit_unit<E>(self) -> std::result::Result<Self::Value, E> {
                    Ok(None)
                }
                fn visit_bool<E>(self, _: bool) -> std::result::Result<Self::Value, E> {
                    Ok(None)
                }
                fn visit_i64<E>(self, _: i64) -> std::result::Result<Self::Value, E> {
                    Ok(None)
                }
                fn visit_u64<E>(self, _: u64) -> std::result::Result<Self::Value, E> {
                    Ok(None)
                }
                fn visit_f64<E>(self, _: f64) -> std::result::Result<Self::Value, E> {
                    Ok(None)
                }
                fn visit_str<E>(self, _: &str) -> std::result::Result<Self::Value, E> {
                    Ok(None)
                }
            }
            d.deserialize_any(V(self.0))
        }
    }

    /// One row of a page: an object keeps only the wanted columns; anything else is kept whole.
    pub(super) struct RowSeed<'a>(pub(super) &'a [&'a str]);
    impl<'de> serde::de::DeserializeSeed<'de> for RowSeed<'_> {
        type Value = Value;
        fn deserialize<D: serde::Deserializer<'de>>(self, d: D) -> std::result::Result<Value, D::Error> {
            struct V<'a>(&'a [&'a str]);
            impl<'de> serde::de::Visitor<'de> for V<'_> {
                type Value = Value;
                fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                    f.write_str("a row")
                }
                fn visit_map<A: serde::de::MapAccess<'de>>(self, mut m: A) -> std::result::Result<Value, A::Error> {
                    let mut row = serde_json::Map::new();
                    while let Some(k) = m.next_key::<std::borrow::Cow<str>>()? {
                        if self.0.contains(&k.as_ref()) {
                            row.insert(k.into_owned(), m.next_value::<Value>()?);
                        } else {
                            m.next_value::<serde::de::IgnoredAny>()?;
                        }
                    }
                    Ok(Value::Object(row))
                }
                fn visit_unit<E>(self) -> std::result::Result<Value, E> {
                    Ok(Value::Null)
                }
                fn visit_bool<E>(self, b: bool) -> std::result::Result<Value, E> {
                    Ok(Value::Bool(b))
                }
                fn visit_i64<E>(self, n: i64) -> std::result::Result<Value, E> {
                    Ok(n.into())
                }
                fn visit_u64<E>(self, n: u64) -> std::result::Result<Value, E> {
                    Ok(n.into())
                }
                fn visit_f64<E>(self, n: f64) -> std::result::Result<Value, E> {
                    Ok(serde_json::Number::from_f64(n).map_or(Value::Null, Value::Number))
                }
                fn visit_str<E>(self, s: &str) -> std::result::Result<Value, E> {
                    Ok(Value::String(s.to_owned()))
                }
                fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> std::result::Result<Value, A::Error> {
                    let mut items = Vec::new();
                    while let Some(v) = seq.next_element::<Value>()? {
                        items.push(v);
                    }
                    Ok(Value::Array(items))
                }
            }
            d.deserialize_any(V(self.0))
        }
    }

    /// A cell as the old code's `r.COL`: None when null or absent, else its text.
    pub fn text(row: &Value, col: &str) -> Option<String> {
        match &row[col] {
            Value::Null => None,
            v => Some(js::text(v)),
        }
    }

    /// The old code's `num(r.COL)`: the number when it is one, else 0.
    pub fn num(row: &Value, col: &str) -> f64 {
        let n = js::number(&row[col]);
        if n.is_finite() {
            n
        } else {
            0.0
        }
    }

    /// The old code's `r.COL` put straight into a row to store: the key is left out when the source has no such
    /// column, exactly as JavaScript leaves out `undefined`.
    pub fn copy(into: &mut serde_json::Map<String, Value>, column: &str, row: &Value, col: &str) {
        if let Some(v) = row.get(col) {
            into.insert(column.to_string(), v.clone());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::sfg::{PageSeed, RowSeed};
    use serde::de::DeserializeSeed;
    use serde_json::{json, Value};

    fn page(text: &str, cols: &[&str]) -> Option<Vec<Value>> {
        PageSeed(cols).deserialize(&mut serde_json::Deserializer::from_str(text)).unwrap()
    }

    #[test]
    fn a_page_keeps_only_the_named_columns_and_whole_non_objects() {
        let got = page(r#"[{"A":"1","B":null,"C":2.5,"D":{"x":[1]}},null,7,{"A":"x"}]"#, &["A", "C"]).unwrap();
        assert_eq!(got, vec![json!({"A": "1", "C": 2.5}), Value::Null, json!(7), json!({"A": "x"})]);
        assert_eq!(page(r#"{"error":"nope"}"#, &["A"]), None);
        assert_eq!(page("[]", &["A"]).unwrap(), Vec::<Value>::new());
        let _ = RowSeed(&[]); // both seeds are reachable from the tests
    }
}
