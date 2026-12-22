//! Postgres for jobs. Rows travel as JSON both ways, so a job needs no struct per table:
//!   reads   `db.rows("select ... from {t} where day >= $1", &[json!("2026-12-01")])` -> one JSON object per row
//!   writes  `db.create / create_many / update / update_many / upsert / delete_many / exec`
//! Column and table names are the database's own (snake_case), never Prisma's.
//!
//! In a dry run every write is put in the report and NOT done; what it returns is what a real run would have
//! written, with "dry-N" where the database would have made an id. Reads always go to the real database.

use std::{collections::BTreeMap, error::Error, sync::Arc};

use anyhow::{anyhow, bail, Context, Result};
use bytes::BytesMut;
use serde_json::{json, Map, Value};
use tokio_postgres::types::{to_sql_checked, Format, IsNull, ToSql, Type};

use crate::plan;

/// Rows a statement carries at most: a whole table in one statement is too much for one message.
const CHUNK: usize = 2000;

/// Every parameter goes as text and Postgres reads it as the type its place in the SQL needs, like a quoted literal.
#[derive(Debug)]
struct Txt(Option<String>);

impl ToSql for Txt {
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> std::result::Result<IsNull, Box<dyn Error + Sync + Send>> {
        match &self.0 {
            None => Ok(IsNull::Yes),
            Some(s) => {
                out.extend_from_slice(s.as_bytes());
                Ok(IsNull::No)
            }
        }
    }
    fn accepts(_: &Type) -> bool {
        true
    }
    fn encode_format(&self, _: &Type) -> Format {
        Format::Text
    }
    to_sql_checked!();
}

/// 2.0 becomes 2 all the way down: JavaScript has one number type, and "2.0" is not an integer to Postgres.
pub fn whole_numbers(v: &Value) -> Value {
    match v {
        Value::Number(n) if n.is_f64() => match n.as_f64() {
            Some(f) if f.fract() == 0.0 && f.abs() < 9.0e15 => json!(f as i64),
            _ => v.clone(),
        },
        Value::Array(a) => Value::Array(a.iter().map(whole_numbers).collect()),
        Value::Object(m) => Value::Object(m.iter().map(|(k, x)| (k.clone(), whole_numbers(x))).collect()),
        _ => v.clone(),
    }
}

/// `whole_numbers` in place: no copy of the rows is made.
pub fn whole_numbers_mut(v: &mut Value) {
    match v {
        Value::Number(n) if n.is_f64() => {
            if let Some(f) = n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 9.0e15) {
                *v = json!(f as i64);
            }
        }
        Value::Array(a) => a.iter_mut().for_each(whole_numbers_mut),
        Value::Object(m) => m.values_mut().for_each(whole_numbers_mut),
        _ => {}
    }
}

fn txt(v: &Value) -> Txt {
    Txt(match whole_numbers(v) {
        Value::Null => None,
        Value::String(s) => Some(s),
        other => Some(other.to_string()),
    })
}

fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Columns a table fills by itself in Prisma, which the database does not: from the app's schema (schema-map.json).
#[derive(Default, Clone)]
struct TableMeta {
    /// column -> "cuid" | "uuid" | "autoincrement"
    gen: BTreeMap<String, String>,
    updated_at: Vec<String>,
}

#[derive(Clone)]
pub struct Db {
    client: Arc<tokio_postgres::Client>,
    schema: Option<String>,
    meta: Arc<BTreeMap<String, TableMeta>>,
}

/// Tries the host's addresses one by one, IPv4 first (Docker has no IPv6 route). `Config::connect` does this itself but
/// reports only the LAST failure, so a login refusal on an IPv4 address was hidden behind "Network is unreachable" from
/// the IPv6 ones. Here a network failure moves on to the next address; any other failure (TLS, login) is the real
/// answer and is returned at once. A URL that is not a plain TCP host (a socket path) is connected as it is.
/// Runs the connection in the background; the client talks to it.
fn keep_open<C: std::future::Future<Output = Result<(), tokio_postgres::Error>> + Send + 'static>(client: tokio_postgres::Client, connection: C) -> tokio_postgres::Client {
    tokio::spawn(async move {
        if let Err(e) = connection.await {
            // the cause (reset, timeout, closed by the server) is the error's source, which Display leaves out
            eprintln!("database connection lost: {e}{}", e.source().map(|s| format!(": {s}")).unwrap_or_default());
        }
    });
    client
}

/// sslmode=prefer (also the default when the URL names none) takes TLS without checking the certificate, as psql does, so a
/// LAN server with a self-signed one is reached as the old clients reached it (psql: unverified TLS; postgres.js: plain).
/// require, and anything else, checks it against the web's roots.
fn verifies(config: &tokio_postgres::Config) -> bool {
    config.get_ssl_mode() != tokio_postgres::config::SslMode::Prefer
}

fn tls_for(config: &tokio_postgres::Config) -> Result<rustls::ClientConfig> {
    #[allow(deprecated)] // ring builds with a C compiler alone; the newer default needs more in the image
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone()).with_safe_default_protocol_versions()?;
    Ok(if verifies(config) {
        builder.with_root_certificates(rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() }).with_no_client_auth()
    } else {
        builder.dangerous().with_custom_certificate_verifier(Arc::new(AnyCertificate(provider))).with_no_client_auth()
    })
}

/// Takes any certificate; the handshake's signatures are still checked, so the session is encrypted, only not authenticated.
#[derive(Debug)]
struct AnyCertificate(Arc<rustls::crypto::CryptoProvider>);

impl rustls::client::danger::ServerCertVerifier for AnyCertificate {
    fn verify_server_cert(
        &self,
        _: &rustls::pki_types::CertificateDer<'_>,
        _: &[rustls::pki_types::CertificateDer<'_>],
        _: &rustls::pki_types::ServerName<'_>,
        _: &[u8],
        _: rustls::pki_types::UnixTime,
    ) -> std::result::Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &rustls::pki_types::CertificateDer<'_>,
        dss: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.0.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

async fn connect_each_address(config: &tokio_postgres::Config, tls: rustls::ClientConfig) -> Result<tokio_postgres::Client> {
    use tokio_postgres::config::Host;
    let tcp = match (config.get_hosts().first(), config.get_hostaddrs().is_empty()) {
        (Some(Host::Tcp(h)), true) => Some((h.clone(), config.get_ports().first().copied().unwrap_or(5432))),
        _ => None,
    };
    let Some((host, port)) = tcp else {
        let (client, connection) = config.connect(tokio_postgres_rustls::MakeRustlsConnect::new(tls)).await?;
        return Ok(keep_open(client, connection));
    };
    let mut addrs: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host.as_str(), port)).await.with_context(|| format!("looking up the database host {host}"))?.collect();
    addrs.sort_by_key(|a| a.is_ipv6()); // stable: IPv4 first, the resolver's order otherwise
    let mut last = None;
    for addr in addrs {
        let mut one = config.clone();
        one.hostaddr(addr.ip()); // the name stays for the certificate check; only where to connect changes
        match one.connect(tokio_postgres_rustls::MakeRustlsConnect::new(tls.clone())).await {
            Ok((client, connection)) => return Ok(keep_open(client, connection)),
            Err(e) => {
                let network = e.source().is_some_and(|s| s.is::<std::io::Error>());
                if !network {
                    return Err(e.into());
                }
                last = Some(e);
            }
        }
    }
    Err(last.map(anyhow::Error::from).unwrap_or_else(|| anyhow!("the database host {host} has no address")))
}

impl Db {
    /// Connects with the URL in the environment variable `var`. `schema_map` is the app's schema-map.json ("{}" for none).
    pub async fn from_env(var: &str, schema_map: &str) -> Result<Db> {
        let url = std::env::var(var).ok().filter(|u| !u.is_empty()).ok_or_else(|| anyhow!("{var} is not set"))?;
        Db::connect(&url, schema_map).await.with_context(|| format!("connecting to the database in {var}"))
    }

    pub async fn connect(url: &str, schema_map: &str) -> Result<Db> {
        // Prisma and Neon add URL options this driver does not know (schema, pgbouncer, connection_limit...): drop them.
        // channel_binding is dropped on purpose: Neon's pooler does not offer it, so "require" can never succeed, and Node's
        // Neon driver ignores it too.
        let known = ["sslmode", "application_name", "connect_timeout", "options"];
        let (head, query) = url.split_once('?').unwrap_or((url, ""));
        let kept: Vec<&str> = query.split('&').filter(|p| known.contains(&p.split('=').next().unwrap_or(""))).collect();
        let clean = if kept.is_empty() { head.to_string() } else { format!("{head}?{}", kept.join("&")) };
        let config: tokio_postgres::Config = clean.parse().context("the database URL cannot be read")?;

        let client = connect_each_address(&config, tls_for(&config)?).await?;

        let raw: BTreeMap<String, Value> = serde_json::from_str(schema_map).context("schema-map.json")?;
        let meta = raw
            .into_iter()
            .map(|(table, m)| {
                let gen = m["gen"].as_object().map(|g| g.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string())).collect()).unwrap_or_default();
                let updated_at = m["updatedAt"].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()).unwrap_or_default();
                (table, TableMeta { gen, updated_at })
            })
            .collect();
        Ok(Db { client: Arc::new(client), schema: None, meta: Arc::new(meta) })
    }

    /// The same connection, for a plant that keeps its tables in its own Postgres schema.
    pub fn in_schema(&self, schema: Option<&str>) -> Db {
        Db { schema: schema.map(str::to_owned), ..self.clone() }
    }

    /// A table's name for SQL, quoted and with the schema: `format!("select * from {}", db.t("club_lots"))`.
    pub fn t(&self, table: &str) -> String {
        match &self.schema {
            Some(s) => format!("{}.{}", ident(s), ident(table)),
            None => ident(table),
        }
    }

    /// The table as the report names it: "dhulagori.club_lots", or "club_lots" in the default schema.
    fn label(&self, table: &str) -> String {
        self.schema.as_ref().map(|s| format!("{s}.{table}")).unwrap_or_else(|| table.to_string())
    }

    fn meta(&self, table: &str) -> TableMeta {
        self.meta.get(table).cloned().unwrap_or_default()
    }

    async fn query(&self, sql: &str, params: &[Value]) -> Result<Vec<tokio_postgres::Row>> {
        let owned: Vec<Txt> = params.iter().map(txt).collect();
        let typed: Vec<(&(dyn ToSql + Sync), Type)> = owned.iter().map(|p| (p as &(dyn ToSql + Sync), Type::UNKNOWN)).collect();
        self.client.query_typed(sql, &typed).await.map_err(|e| anyhow!("{}\n  in: {}", e.as_db_error().map(|d| d.message().to_string()).unwrap_or_else(|| e.to_string()), sql.chars().take(400).collect::<String>()))
    }

    /// A read: each row as a JSON object keyed by column. Dates come as "2026-12-17", times as
    /// "2026-12-17T10:00:00+00:00" (js::iso_from_db turns either into JavaScript's spelling).
    pub async fn rows(&self, sql: &str, params: &[Value]) -> Result<Vec<Value>> {
        use futures_util::TryStreamExt;
        let wrapped = format!("select to_jsonb(q) from ({sql}) q");
        let failed = |e: tokio_postgres::Error| anyhow!("{}\n  in: {}", e.as_db_error().map(|d| d.message().to_string()).unwrap_or_else(|| e.to_string()), wrapped.chars().take(400).collect::<String>());
        let owned: Vec<Txt> = params.iter().map(txt).collect();
        let typed = owned.iter().map(|p| (p as &(dyn ToSql + Sync), Type::UNKNOWN));
        // One row at a time: each row's raw bytes are dropped as soon as it is a Value, so the result is never held twice.
        let stream = self.client.query_typed_raw(&wrapped, typed).await.map_err(failed)?;
        futures_util::pin_mut!(stream);
        let mut out = Vec::new();
        while let Some(r) = stream.try_next().await.map_err(failed)? {
            out.push(r.get::<_, Value>(0));
        }
        Ok(out)
    }

    /// A read of at most one row.
    pub async fn one(&self, sql: &str, params: &[Value]) -> Result<Option<Value>> {
        Ok(self.rows(sql, params).await?.into_iter().next())
    }

    /// Every row of `table` that `where_` picks (see `where_sql`), in no promised order.
    pub async fn find(&self, table: &str, where_: &Value) -> Result<Vec<Value>> {
        let mut p = Vec::new();
        let cond = where_sql(where_, &mut p)?;
        self.rows(&format!("select t.* from {} t where {cond}", self.t(table)), &p).await
    }

    pub async fn count(&self, table: &str, where_: &Value) -> Result<u64> {
        let mut p = Vec::new();
        let cond = where_sql(where_, &mut p)?;
        let rows = self.query(&format!("select count(*) from {} t where {cond}", self.t(table)), &p).await?;
        Ok(rows[0].get::<_, i64>(0) as u64)
    }

    /// Inserts one row and returns it as stored. Dry run: returns `data` with "dry-N" for an id the database would make.
    pub async fn create(&self, table: &str, data: Value) -> Result<Value> {
        let data = whole_numbers(&data);
        plan::record(json!({ "op": "create", "table": self.label(table), "data": data }));
        let meta = self.meta(table);
        let mut row = data.as_object().cloned().ok_or_else(|| anyhow!("create {table}: data must be an object"))?;
        if plan::dry() {
            for col in meta.gen.keys().filter(|c| !row.contains_key(*c)).cloned().collect::<Vec<_>>() {
                row.insert(col, plan::dry_id());
            }
            return Ok(Value::Object(row));
        }
        fill_generated(&mut row, &meta, true);
        let t = self.t(table);
        let sql = if row.is_empty() {
            format!("insert into {t} as t default values returning to_jsonb(t)")
        } else {
            let cols = row.keys().map(|c| ident(c)).collect::<Vec<_>>().join(", ");
            format!("insert into {t} as t ({cols}) select {cols} from jsonb_populate_record(null::{t}, $1::jsonb) returning to_jsonb(t)")
        };
        let params = if row.is_empty() { vec![] } else { vec![Value::Object(row)] };
        Ok(self.query(&sql, &params).await?.first().map(|r| r.get::<_, Value>(0)).unwrap_or(Value::Null))
    }

    /// Inserts many rows; `skip_duplicates` leaves out a row whose key is already there. Returns how many it was given
    /// to insert (a dry run cannot know which would be skipped).
    pub async fn create_many(&self, table: &str, rows: Vec<Value>, skip_duplicates: bool) -> Result<u64> {
        let mut rows = rows;
        rows.iter_mut().for_each(whole_numbers_mut);
        if plan::dry() {
            // the report line borrows the row: no copy of it is made (fields in the order json! sorted its keys)
            #[derive(serde::Serialize)]
            #[allow(non_snake_case)]
            struct Line<'a> {
                data: &'a Value,
                op: &'static str,
                #[serde(skip_serializing_if = "Option::is_none")]
                skipDuplicates: Option<bool>,
                table: &'a str,
            }
            let label = self.label(table);
            for r in &rows {
                plan::record_ser(&Line { data: r, op: "create", skipDuplicates: skip_duplicates.then_some(true), table: &label });
            }
            return Ok(rows.len() as u64);
        }
        // (outside a dry run the report is off, so nothing is recorded here)
        let (t, meta) = (self.t(table), self.meta(table));
        // Rows are sent in runs that share their columns, in the order given: a column a row leaves out gets its
        // default and not NULL, and ids the database numbers follow the rows' order, as with Prisma.
        let mut runs: Vec<(Vec<String>, Vec<Value>)> = Vec::new();
        for r in rows {
            let Value::Object(mut row) = r else { bail!("create_many {table}: every row must be an object") };
            fill_generated(&mut row, &meta, true);
            let joins_last = runs.last().is_some_and(|(k, group)| group.len() < CHUNK && k.len() == row.len() && k.iter().zip(row.keys()).all(|(a, b)| a == b));
            if joins_last {
                runs.last_mut().expect("checked above").1.push(Value::Object(row));
            } else {
                let keys: Vec<String> = row.keys().cloned().collect();
                runs.push((keys, vec![Value::Object(row)]));
            }
        }
        let mut done = 0;
        let tail = if skip_duplicates { " on conflict do nothing" } else { "" };
        for (keys, chunk) in runs {
            let cols = keys.iter().map(|c| ident(c)).collect::<Vec<_>>().join(", ");
            let sql = if keys.is_empty() {
                format!("with w as (insert into {t} select from generate_series(1, {}){tail} returning 1) select count(*) from w", chunk.len())
            } else {
                format!("with w as (insert into {t} ({cols}) select {cols} from jsonb_populate_recordset(null::{t}, $1::jsonb){tail} returning 1) select count(*) from w")
            };
            let params = if keys.is_empty() { vec![] } else { vec![Value::Array(chunk)] };
            done += self.query(&sql, &params).await?[0].get::<_, i64>(0) as u64;
        }
        Ok(done)
    }

    /// Changes the one row `where_` picks and returns it; no such row is an error, as Prisma's P2025 was. Dry run: the key values of `where_` with `data` over them
    /// (the stored row is not read: a job with thousands of updates would pay a read for each).
    pub async fn update(&self, table: &str, where_: Value, data: Value) -> Result<Value> {
        let data = whole_numbers(&data);
        plan::record(json!({ "op": "update", "table": self.label(table), "where": where_, "data": data }));
        if plan::dry() {
            let mut row: Map<String, Value> = where_.as_object().map(|m| m.iter().filter(|(_, v)| !v.is_object()).map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
            row.extend(data.as_object().cloned().unwrap_or_default());
            return Ok(Value::Object(row));
        }
        let row = self.update_rows(table, &where_, &data).await?.into_iter().next();
        row.ok_or_else(|| anyhow!("update {table}: no row matches {where_} (Prisma P2025: No record was found for an update.)"))
    }

    /// `update` for many rows of one table, each picked by its own `key` value, in ONE statement instead of a round trip per
    /// row (a trip costs ~70 ms to a remote database: 19,000 rows took over 20 minutes, and the connection died first).
    /// `rows`: (key value, data); the caller passes a few hundred at a time. The report holds the lines `update` would make,
    /// in the same order. A key that matches no row is an error, as in `update`.
    /// shortcut: the data of every row must have the same columns (the SET list comes from the first): true for rows one
    /// function builds; group by columns first if rows ever differ.
    pub async fn update_batch(&self, table: &str, key: &str, rows: Vec<(Value, Value)>) -> Result<u64> {
        let label = self.label(table);
        let rows: Vec<(Value, Value)> = rows.into_iter().map(|(k, d)| (k, whole_numbers(&d))).collect();
        for (k, d) in &rows {
            plan::record(json!({ "op": "update", "table": label, "where": { key: k }, "data": d }));
        }
        if plan::dry() {
            return Ok(rows.len() as u64);
        }
        if rows.is_empty() {
            return Ok(0);
        }
        let meta = self.meta(table);
        let mut sent = Vec::with_capacity(rows.len());
        for (k, d) in &rows {
            let mut row = d.as_object().cloned().ok_or_else(|| anyhow!("update_batch {table}: data must be an object"))?;
            fill_generated(&mut row, &meta, false);
            row.insert(key.to_string(), k.clone());
            sent.push(Value::Object(row));
        }
        let cols: Vec<&String> = sent[0].as_object().into_iter().flat_map(|m| m.keys()).filter(|c| *c != key).collect();
        if cols.is_empty() {
            bail!("update_batch {table}: no columns to change");
        }
        let (t, k) = (self.t(table), ident(key));
        let set = cols.iter().map(|c| format!("{0} = r.{0}", ident(c))).collect::<Vec<_>>().join(", ");
        let sql = format!("with u as (update {t} as t set {set} from jsonb_populate_recordset(null::{t}, $1::jsonb) r where t.{k} = r.{k} returning 1) select count(*) from u");
        let changed = self.query(&sql, &[Value::Array(sent)]).await?[0].get::<_, i64>(0) as u64;
        if changed != rows.len() as u64 {
            bail!("update {table}: {changed} of {} rows changed; a key matches no row or comes twice (Prisma P2025: No record was found for an update.)", rows.len());
        }
        Ok(changed)
    }

    /// Changes every row `where_` picks; returns how many (dry run: how many it would change).
    pub async fn update_many(&self, table: &str, where_: Value, data: Value) -> Result<u64> {
        let data = whole_numbers(&data);
        plan::record(json!({ "op": "update", "table": self.label(table), "where": where_, "data": data }));
        if plan::dry() {
            return if has_dry_id(&where_) { Ok(0) } else { self.count(table, &where_).await };
        }
        Ok(self.update_rows(table, &where_, &data).await?.len() as u64)
    }

    async fn update_rows(&self, table: &str, where_: &Value, data: &Value) -> Result<Vec<Value>> {
        let mut row = data.as_object().cloned().ok_or_else(|| anyhow!("update {table}: data must be an object"))?;
        fill_generated(&mut row, &self.meta(table), false);
        let t = self.t(table);
        let mut p = vec![Value::Object(row.clone())];
        let cond = where_sql(where_, &mut p)?;
        if row.is_empty() {
            return self.rows(&format!("select t.* from {t} t where {cond}"), &p[1..]).await;
        }
        let set = row.keys().map(|c| format!("{0} = r.{0}", ident(c))).collect::<Vec<_>>().join(", ");
        let sql = format!("update {t} as t set {set} from jsonb_populate_record(null::{t}, $1::jsonb) r where {cond} returning to_jsonb(t)");
        Ok(self.query(&sql, &p).await?.iter().map(|r| r.get::<_, Value>(0)).collect())
    }

    /// The row `where_` picks gets `update`; when there is none, `create` is inserted. Returns the row.
    pub async fn upsert(&self, table: &str, where_: Value, create: Value, update: Value) -> Result<Value> {
        let (create, update) = (whole_numbers(&create), whole_numbers(&update));
        plan::record(json!({ "op": "upsert", "table": self.label(table), "where": where_, "create": create, "update": update }));
        let found = if has_dry_id(&where_) { None } else { self.find(table, &where_).await?.into_iter().next() };
        if plan::dry() {
            let mut row = found.as_ref().and_then(|r| r.as_object().cloned()).unwrap_or_default();
            let over = if found.is_some() { &update } else { &create };
            row.extend(over.as_object().cloned().unwrap_or_default());
            if found.is_none() {
                for col in self.meta(table).gen.keys().filter(|c| !row.contains_key(*c)).cloned().collect::<Vec<_>>() {
                    row.insert(col, plan::dry_id());
                }
            }
            return Ok(Value::Object(row));
        }
        // shortcut: read then write, not one statement; fine for one job at a time on a table, upgrade to ON CONFLICT if two writers appear.
        if found.is_none() {
            let mut row = create.as_object().cloned().ok_or_else(|| anyhow!("upsert {table}: create must be an object"))?;
            fill_generated(&mut row, &self.meta(table), true);
            let t = self.t(table);
            let cols = row.keys().map(|c| ident(c)).collect::<Vec<_>>().join(", ");
            let sql = format!("insert into {t} as t ({cols}) select {cols} from jsonb_populate_record(null::{t}, $1::jsonb) returning to_jsonb(t)");
            return Ok(self.query(&sql, &[Value::Object(row)]).await?.first().map(|r| r.get::<_, Value>(0)).unwrap_or(Value::Null));
        }
        Ok(self.update_rows(table, &where_, &update).await?.into_iter().next().unwrap_or(Value::Null))
    }

    /// Deletes every row `where_` picks (`json!({})` is the whole table); returns how many.
    pub async fn delete_many(&self, table: &str, where_: Value) -> Result<u64> {
        plan::record(json!({ "op": "delete", "table": self.label(table), "where": where_ }));
        if plan::dry() {
            return if has_dry_id(&where_) { Ok(0) } else { self.count(table, &where_).await };
        }
        let mut p = Vec::new();
        let cond = where_sql(&where_, &mut p)?;
        let rows = self.query(&format!("with w as (delete from {} t where {cond} returning 1) select count(*) from w", self.t(table)), &p).await?;
        Ok(rows[0].get::<_, i64>(0) as u64)
    }

    /// A write in plain SQL, for what the calls above cannot say. Returns rows changed (0 in a dry run).
    pub async fn exec(&self, sql: &str, params: &[Value]) -> Result<u64> {
        let line = json!({ "op": "sql", "sql": sql.split_whitespace().collect::<Vec<_>>().join(" "), "params": params.iter().map(whole_numbers).collect::<Vec<_>>() });
        self.exec_as(line, sql, params).await
    }

    /// As `exec`, with the report line given by the caller: for a write the old script made through Prisma in a shape
    /// the calls above do not have (a relation filter, an increment). `line` must be what the old script's report shows.
    pub async fn exec_as(&self, line: Value, sql: &str, params: &[Value]) -> Result<u64> {
        plan::record(line);
        if plan::dry() {
            return Ok(0);
        }
        let owned: Vec<Txt> = params.iter().map(txt).collect();
        let refs: Vec<&(dyn ToSql + Sync)> = owned.iter().map(|p| p as &(dyn ToSql + Sync)).collect();
        self.client.execute(sql, &refs).await.map_err(|e| anyhow!("{}\n  in: {}", e.as_db_error().map(|d| d.message().to_string()).unwrap_or_else(|| e.to_string()), sql.chars().take(400).collect::<String>()))
    }

    /// Starts a transaction on this connection: the writes up to `commit` happen together or not at all.
    /// No-op in a dry run, which writes nothing.
    pub async fn begin(&self) -> Result<()> {
        self.control("begin").await
    }

    pub async fn commit(&self) -> Result<()> {
        self.control("commit").await
    }

    pub async fn rollback(&self) -> Result<()> {
        self.control("rollback").await
    }

    async fn control(&self, word: &str) -> Result<()> {
        if !plan::dry() {
            self.client.batch_execute(word).await?;
        }
        Ok(())
    }
}

/// Prisma fills these itself, so a real write must too: a cuid or uuid id that was not given, and updated-at columns.
fn fill_generated(row: &mut Map<String, Value>, meta: &TableMeta, creating: bool) {
    if creating {
        for (col, kind) in &meta.gen {
            if row.contains_key(col) {
                continue;
            }
            match kind.as_str() {
                "cuid" => row.insert(col.clone(), json!(cuid::cuid1().unwrap_or_default())),
                "uuid" => row.insert(col.clone(), json!(uuid::Uuid::new_v4().to_string())),
                _ => None, // autoincrement: the database's own default
            };
        }
    }
    for col in &meta.updated_at {
        row.entry(col.clone()).or_insert_with(|| json!(crate::js::now_iso()));
    }
}

/// A row a dry run did not insert has no real key, so nothing can be looked up by it.
fn has_dry_id(where_: &Value) -> bool {
    where_.as_object().is_some_and(|m| m.values().any(|v| v.as_str().is_some_and(|s| s.starts_with("dry-"))))
}

/// `{"plant": "kgp", "no": 4}` -> `t."plant" = $1 and t."no" = $2`. A value may also be null (IS NULL) or one of
/// `{"in": [..]}`, `{"notIn": [..]}`, `{"not": v}`, `{"lt"|"lte"|"gt"|"gte": v}`. `{}` picks every row.
/// The table must be aliased `t` in the statement. Anything richer: write the SQL and use `exec_as`.
pub fn where_sql(where_: &Value, params: &mut Vec<Value>) -> Result<String> {
    let map = where_.as_object().ok_or_else(|| anyhow!("where must be an object, got {where_}"))?;
    let mut parts = Vec::new();
    let bind = |v: &Value, params: &mut Vec<Value>| {
        params.push(v.clone());
        format!("${}", params.len())
    };
    for (col, v) in map {
        let c = format!("t.{}", ident(col));
        match v {
            Value::Null => parts.push(format!("{c} is null")),
            Value::Object(ops) => {
                if ops.is_empty() {
                    bail!("where {col}: empty condition");
                }
                for (op, x) in ops {
                    parts.push(match (op.as_str(), x) {
                        ("in" | "notIn", Value::Array(list)) => {
                            let marks: Vec<String> = list.iter().map(|i| bind(i, params)).collect();
                            match (op.as_str(), marks.is_empty()) {
                                ("in", true) => "false".to_string(),
                                ("notIn", true) => "true".to_string(),
                                ("in", _) => format!("{c} in ({})", marks.join(", ")),
                                _ => format!("{c} not in ({})", marks.join(", ")),
                            }
                        }
                        ("not", Value::Null) => format!("{c} is not null"),
                        ("not", x) => format!("{c} <> {}", bind(x, params)),
                        ("equals", Value::Null) => format!("{c} is null"),
                        ("equals", x) => format!("{c} = {}", bind(x, params)),
                        ("lt", x) => format!("{c} < {}", bind(x, params)),
                        ("lte", x) => format!("{c} <= {}", bind(x, params)),
                        ("gt", x) => format!("{c} > {}", bind(x, params)),
                        ("gte", x) => format!("{c} >= {}", bind(x, params)),
                        _ => bail!("where {col}: {op} is not supported here; write the SQL and use exec_as"),
                    });
                }
            }
            scalar => parts.push(format!("{c} = {}", bind(scalar, params))),
        }
    }
    Ok(if parts.is_empty() { "true".into() } else { parts.join(" and ") })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_sslmode_prefer_skips_the_certificate_check() {
        let mode = |url: &str| verifies(&url.parse().unwrap());
        assert!(!mode("postgres://u:p@10.0.0.5/db"));
        assert!(!mode("postgres://u:p@10.0.0.5/db?sslmode=prefer"));
        assert!(mode("postgres://u:p@x.neon.tech/db?sslmode=require"));
        assert!(mode("postgres://u:p@10.0.0.5/db?sslmode=disable"));
        for url in ["postgres://h/db", "postgres://h/db?sslmode=require"] {
            tls_for(&url.parse().unwrap()).unwrap();
        }
    }

    #[test]
    fn where_becomes_sql_with_numbered_parameters() {
        let mut p = vec![json!("first")];
        let sql = where_sql(&json!({ "plant": "kgp", "gone": null, "no": { "in": [1, 2] }, "day": { "gte": "2026-12-01", "lt": "2026-12-31" } }), &mut p).unwrap();
        assert_eq!(sql, r#"t."day" >= $2 and t."day" < $3 and t."gone" is null and t."no" in ($4, $5) and t."plant" = $6"#);
        assert_eq!(p.len(), 6);
        assert_eq!(where_sql(&json!({}), &mut vec![]).unwrap(), "true");
        assert_eq!(where_sql(&json!({ "id": { "in": [] } }), &mut vec![]).unwrap(), "false");
        assert!(where_sql(&json!({ "deliveries": { "none": {} } }), &mut vec![]).is_err());
    }

    // A refused port is a network failure: every address is tried, and the error names the connection, not a login.
    // The "channel_binding=require" part of a Neon URL is dropped, so the URL still reads.
    #[tokio::test]
    async fn a_closed_port_fails_as_a_connection_error_and_channel_binding_is_ignored() {
        let e = Db::connect("postgres://u:p@127.0.0.1:1/x?sslmode=require&channel_binding=require", "{}").await.err().expect("nothing listens on port 1");
        assert!(format!("{e:#}").contains("error connecting to server"), "{e:#}");
    }

    // Against a real Postgres: runs only when TEST_DATABASE_URL names a throwaway one (it makes and drops a table).
    #[tokio::test]
    async fn update_batch_changes_each_row_by_its_key() {
        let Ok(url) = std::env::var("TEST_DATABASE_URL") else { return };
        let db = Db::connect(&url, "{}").await.unwrap();
        db.exec("drop table if exists ub_test", &[]).await.unwrap();
        db.exec("create table ub_test (id bigint primary key, name text, n int)", &[]).await.unwrap();
        db.exec("insert into ub_test values (1, 'a', 1), (2, 'b', 2), (3, 'c', 3)", &[]).await.unwrap();
        let rows = vec![(json!(1), json!({ "name": "x", "n": 10.0 })), (json!(3), json!({ "name": null, "n": 30 }))];
        assert_eq!(db.update_batch("ub_test", "id", rows).await.unwrap(), 2);
        let got = db.rows("select id, name, n from ub_test order by id", &[]).await.unwrap();
        assert_eq!(got, vec![json!({ "id": 1, "name": "x", "n": 10 }), json!({ "id": 2, "name": "b", "n": 2 }), json!({ "id": 3, "name": null, "n": 30 })]);
        let e = db.update_batch("ub_test", "id", vec![(json!(2), json!({ "n": 20 })), (json!(99), json!({ "n": 99 }))]).await.unwrap_err();
        assert!(e.to_string().contains("1 of 2 rows changed"), "{e}");
        assert_eq!(db.update_batch("ub_test", "id", vec![]).await.unwrap(), 0);
        db.exec("drop table ub_test", &[]).await.unwrap();
    }

    #[test]
    fn numbers_and_parameters_are_spelled_for_postgres() {
        assert_eq!(whole_numbers(&json!({ "a": 2.0, "b": [1.5, 3.0] })), json!({ "a": 2, "b": [1.5, 3] }));
        assert_eq!(txt(&json!(2.0)).0.as_deref(), Some("2"));
        assert_eq!(txt(&json!("x")).0.as_deref(), Some("x"));
        assert_eq!(txt(&json!(null)).0, None);
        assert_eq!(txt(&json!(["a"])).0.as_deref(), Some(r#"["a"]"#));
    }
}
