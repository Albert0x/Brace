//! PostgreSQL。查询都在显式的 READ ONLY 事务里用游标分批取，写入在事务里核对行数后才提交。
use super::{
    net::{Dialer, Wire},
    sql::Parsed,
    Col, ColumnInfo, Grid, IndexInfo, Object, Outcome, Outline, Result, TableInfo, MAX_BYTES,
};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use std::sync::Arc;
use tokio_postgres::{
    config::SslMode, tls::MakeTlsConnect, types::Type, CancelToken, Client, SimpleQueryMessage,
};
use tokio_postgres_rustls::MakeRustlsConnect;

pub(crate) struct Pg {
    client: tokio::sync::Mutex<Client>,
    cancel: CancelToken,
    dialer: Dialer,
    tls: MakeRustlsConnect,
}

/// 「仅加密」：不校验证书，只防旁听，不防冒充。界面上写明了区别，由用户自己选
#[derive(Debug)]
struct Encrypt(Arc<rustls::crypto::CryptoProvider>);
impl rustls::client::danger::ServerCertVerifier for Encrypt {
    fn verify_server_cert(
        &self,
        _: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> std::result::Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        m: &[u8],
        c: &CertificateDer<'_>,
        d: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(m, c, d, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(
        &self,
        m: &[u8],
        c: &CertificateDer<'_>,
        d: &rustls::DigitallySignedStruct,
    ) -> std::result::Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(m, c, d, &self.0.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

fn tls(verify: bool) -> Result<MakeRustlsConnect> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(super::err)?
        .dangerous();
    let config = if verify {
        let v = rustls_platform_verifier::Verifier::new(provider).map_err(super::err)?;
        builder.with_custom_certificate_verifier(Arc::new(v))
    } else {
        builder.with_custom_certificate_verifier(Arc::new(Encrypt(provider)))
    };
    Ok(MakeRustlsConnect::new(config.with_no_client_auth()))
}

fn err(e: tokio_postgres::Error) -> String {
    match e.as_db_error() {
        Some(d) => {
            let mut s = d.message().to_string();
            for extra in [d.detail(), d.hint()].into_iter().flatten() {
                s.push('\n');
                s.push_str(extra);
            }
            s
        }
        None if e.is_closed() => "offline".into(),
        None => {
            // 默认只说 "error connecting to server"，真正的原因在 source 里
            use std::error::Error;
            e.source().map_or(e.to_string(), |s| format!("{e}: {s}"))
        }
    }
}

pub(crate) fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn numeric(t: &Type) -> bool {
    [
        Type::INT2,
        Type::INT4,
        Type::INT8,
        Type::FLOAT4,
        Type::FLOAT8,
        Type::NUMERIC,
        Type::OID,
        Type::MONEY,
    ]
    .contains(t)
}

fn push(messages: Vec<SimpleQueryMessage>, grid: &mut Grid, bytes: &mut usize) -> usize {
    let mut n = 0;
    for m in messages {
        if let SimpleQueryMessage::Row(r) = m {
            n += 1;
            grid.rows.push(
                (0..r.len())
                    .map(|i| {
                        let v = r.get(i).map(String::from);
                        *bytes += v.as_ref().map_or(0, String::len);
                        v
                    })
                    .collect(),
            );
        }
    }
    n
}

/// 写事务成功就提交，其余一律回滚
async fn end<T>(c: &Client, read_only: bool, out: Result<T>) -> Result<T> {
    if read_only || out.is_err() {
        // 连接已断时回滚也会失败，此时服务器那边自然会丢弃事务，报原来的错误更有用
        let end = c.batch_execute("ROLLBACK").await.map_err(err);
        return out.and_then(|v| end.map(|_| v));
    }
    c.batch_execute("COMMIT").await.map_err(|e| {
        if e.as_db_error().is_some() {
            err(e)
        } else {
            "commitUnknown".into()
        }
    })?;
    out
}

impl Pg {
    pub(crate) async fn connect(
        dialer: Dialer,
        user: &str,
        password: &str,
        db: &str,
        tls_mode: super::Tls,
    ) -> Result<Self> {
        let mut config = tokio_postgres::Config::new();
        config
            .user(user)
            .application_name("Brace")
            .ssl_mode(if tls_mode == super::Tls::Off {
                SslMode::Disable
            } else {
                SslMode::Require
            });
        if !password.is_empty() {
            config.password(password);
        }
        if !db.is_empty() {
            config.dbname(db);
        }
        let mut tls = tls(tls_mode != super::Tls::Encrypt)?;
        let stream = dialer.stream().await?;
        let connector =
            MakeTlsConnect::<Wire>::make_tls_connect(&mut tls, &dialer.host).map_err(super::err)?;
        let (client, connection) = config.connect_raw(stream, connector).await.map_err(err)?;
        // 连接断开会反映在 client.is_closed() 上，这里的错误没有别的去处
        tauri::async_runtime::spawn(async move {
            if let Err(e) = connection.await {
                eprintln!("postgres connection: {e}");
            }
        });
        Ok(Self {
            cancel: client.cancel_token(),
            client: client.into(),
            dialer,
            tls,
        })
    }

    pub(crate) async fn interrupt(&self) -> Result<()> {
        let stream = self.dialer.stream().await?;
        let mut tls = self.tls.clone();
        let connector = MakeTlsConnect::<Wire>::make_tls_connect(&mut tls, &self.dialer.host)
            .map_err(super::err)?;
        self.cancel
            .cancel_query_raw(stream, connector)
            .await
            .map_err(err)
    }

    /// 开一个事务。接下来的操作无论成败都要交给 end 收尾，连接才能回到事务之外
    async fn begin(&self, read_only: bool) -> Result<tokio::sync::MutexGuard<'_, Client>> {
        let c = self.client.lock().await;
        c.batch_execute(if read_only {
            "BEGIN READ ONLY"
        } else {
            "BEGIN"
        })
        .await
        .map_err(err)?;
        Ok(c)
    }

    pub(crate) async fn info(&self) -> Result<(String, String, String)> {
        let c = self.client.lock().await;
        let r = c
            .query_one("SELECT current_setting('server_version'), coalesce(current_schema()::text, ''), current_setting('TimeZone')", &[])
            .await
            .map_err(err)?;
        let version: String = r.get(0);
        Ok((
            format!("PostgreSQL {}", version.split(' ').next().unwrap_or("")),
            r.get(1),
            r.get(2),
        ))
    }

    pub(crate) async fn schemas(&self) -> Result<Vec<String>> {
        let c = self.client.lock().await;
        let rows = c
            .query(
                "SELECT nspname::text FROM pg_namespace
                 WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' AND has_schema_privilege(oid, 'USAGE') ORDER BY 1",
                &[],
            )
            .await
            .map_err(err)?;
        Ok(rows.iter().map(|r| r.get(0)).collect())
    }

    pub(crate) async fn objects(&self) -> Result<Vec<Object>> {
        let guard = self.begin(true).await?;
        let c: &Client = &guard;
        let out = async {
            let rows = c
                .query(
                    "SELECT n.nspname::text, c.relname::text, c.relkind IN ('v','m'), c.reltuples::bigint
                     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                     WHERE c.relkind IN ('r','p','v','m','f') AND NOT c.relispartition
                       AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
                     ORDER BY 1, 2 LIMIT 10000",
                    &[],
                )
                .await
                .map_err(err)?;
            Ok(rows
                .iter()
                .map(|r| {
                    let (view, n): (bool, i64) = (r.get(2), r.get(3));
                    // 没 ANALYZE 过的表是 -1，视图没有意义
                    Object { schema: r.get(0), name: r.get(1), view, rows: (!view && n >= 0).then_some(n as u64) }
                })
                .collect())
        }
        .await;
        end(c, true, out).await
    }

    pub(crate) async fn outline(&self) -> Result<Vec<Outline>> {
        let guard = self.begin(true).await?;
        let c: &Client = &guard;
        let out = async {
            let rows = c
                .query(
                    "SELECT n.nspname::text, c.relname::text, a.attname::text
                     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
                     WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r','p','v','m','f') AND NOT c.relispartition
                       AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
                     ORDER BY n.nspname <> coalesce(current_schema(), ''), 1, 2, a.attnum LIMIT 20000",
                    &[],
                )
                .await
                .map_err(err)?;
            Ok(super::group_outline(rows.iter().map(|r| (r.get(0), r.get(1), r.get(2))).collect()))
        }
        .await;
        end(c, true, out).await
    }

    pub(crate) async fn table(&self, schema: &str, name: &str) -> Result<TableInfo> {
        let guard = self.begin(true).await?;
        let c: &Client = &guard;
        let out = async {
            let full = format!("{}.{}", quote(schema), quote(name));
            let head = c
                .query_opt(
                    "SELECT c.oid, c.relkind::text, CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid, true) END
                     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                     WHERE n.nspname = $1::text AND c.relname = $2::text AND c.relkind IN ('r','p','v','m','f')",
                    &[&schema, &name],
                )
                .await
                .map_err(err)?
                .ok_or("noTable")?;
            let oid: u32 = head.get(0);
            let kind: String = head.get(1);
            let columns: Vec<ColumnInfo> = c
                .query(
                    "SELECT a.attname::text, format_type(a.atttypid, a.atttypmod), NOT a.attnotnull,
                       CASE WHEN a.attidentity = 'a' THEN 'GENERATED ALWAYS AS IDENTITY'
                            WHEN a.attidentity <> '' THEN 'GENERATED BY DEFAULT AS IDENTITY'
                            WHEN a.attgenerated <> '' THEN 'GENERATED ALWAYS AS (' || pg_get_expr(d.adbin, d.adrelid) || ') STORED'
                            ELSE pg_get_expr(d.adbin, d.adrelid) END,
                       EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey::int2[])),
                       (SELECT f.confrelid::regclass::text || '.' || t.attname
                          FROM pg_constraint f, unnest(f.conkey, f.confkey) AS k(mine, theirs), pg_attribute t
                         WHERE f.contype = 'f' AND f.conrelid = a.attrelid AND k.mine = a.attnum
                           AND t.attrelid = f.confrelid AND t.attnum = k.theirs LIMIT 1),
                       coalesce(col_description(a.attrelid, a.attnum), '')
                     FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                     WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum",
                    &[&oid],
                )
                .await
                .map_err(err)?
                .iter()
                .map(|r| ColumnInfo {
                    name: r.get(0),
                    kind: r.get(1),
                    nullable: r.get(2),
                    default: r.get(3),
                    primary: r.get(4),
                    generated: r.get::<_, Option<String>>(3).is_some_and(|d| d.starts_with("GENERATED ALWAYS")),
                    references: r.get(5),
                    comment: r.get(6),
                })
                .collect();
            let rows = c
                .query(
                    "SELECT x.relname::text, i.indisunique, m.amname::text,
                       (SELECT string_agg(pg_get_indexdef(i.indexrelid, k, true), ', ' ORDER BY k) FROM generate_series(1, i.indnkeyatts::int) k),
                       pg_get_indexdef(i.indexrelid),
                       EXISTS (SELECT 1 FROM pg_constraint s WHERE s.conindid = i.indexrelid AND s.contype IN ('p','u','x'))
                     FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid JOIN pg_am m ON m.oid = x.relam
                     WHERE i.indrelid = $1 ORDER BY NOT i.indisprimary, 1",
                    &[&oid],
                )
                .await
                .map_err(err)?;
            let indexes = rows
                .iter()
                .map(|r| IndexInfo { name: r.get(0), unique: r.get(1), method: r.get(2), columns: r.get::<_, Option<String>>(3).unwrap_or_default() })
                .collect();

            // PostgreSQL 没有 SHOW CREATE TABLE，按系统表拼一份够看的
            let mut ddl = match head.get::<_, Option<String>>(2) {
                Some(def) => format!("CREATE {} {full} AS\n{def}", if kind == "m" { "MATERIALIZED VIEW" } else { "VIEW" }),
                None => {
                    let mut lines: Vec<String> = columns
                        .iter()
                        .map(|c| {
                            let mut s = format!("  {} {}", quote(&c.name), c.kind);
                            match c.default.as_deref() {
                                Some(d) if d.starts_with("GENERATED ") => s.push_str(&format!(" {d}")),
                                Some(d) => s.push_str(&format!(" DEFAULT {d}")),
                                None => {}
                            }
                            if !c.nullable {
                                s.push_str(" NOT NULL");
                            }
                            s
                        })
                        .collect();
                    for r in c
                        .query("SELECT conname::text, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = $1 AND contype IN ('p','u','f','c','x') ORDER BY contype <> 'p', 1", &[&oid])
                        .await
                        .map_err(err)?
                    {
                        lines.push(format!("  CONSTRAINT {} {}", quote(r.get(0)), r.get::<_, String>(1)));
                    }
                    format!("CREATE TABLE {full} (\n{}\n);", lines.join(",\n"))
                }
            };
            for r in rows.iter().filter(|r| !r.get::<_, bool>(5)) {
                ddl.push_str(&format!("\n\n{};", r.get::<_, String>(4)));
            }
            Ok(TableInfo { select: format!("SELECT * FROM {full}"), columns, indexes, ddl })
        }
        .await;
        end(c, true, out).await
    }

    pub(crate) async fn read(&self, q: &Parsed, limit: usize) -> Result<Grid> {
        let guard = self.begin(true).await?;
        let c: &Client = &guard;
        let out = async {
            // 扩展协议一次只收一条语句，分类漏判时在这里被拒
            let stmt = c.prepare(&q.sql).await.map_err(err)?;
            let columns = stmt
                .columns()
                .iter()
                .map(|c| Col {
                    name: c.name().into(),
                    numeric: numeric(c.type_()),
                })
                .collect();
            let mut grid = Grid {
                columns,
                rows: vec![],
                truncated: false,
            };
            let mut bytes = 0;
            if !q.select {
                push(
                    c.simple_query(&q.sql).await.map_err(err)?,
                    &mut grid,
                    &mut bytes,
                );
                return Ok(grid);
            }
            c.batch_execute(&format!(
                "DECLARE brace_rows NO SCROLL CURSOR FOR {}",
                q.sql
            ))
            .await
            .map_err(err)?;
            // 多取一行用来判断「还有更多」
            while grid.rows.len() <= limit && bytes <= MAX_BYTES {
                let want = (limit + 1 - grid.rows.len()).min(200);
                let got = push(
                    c.simple_query(&format!("FETCH {want} FROM brace_rows"))
                        .await
                        .map_err(err)?,
                    &mut grid,
                    &mut bytes,
                );
                if got < want {
                    return Ok(grid);
                }
            }
            grid.rows.truncate(limit);
            grid.truncated = true;
            Ok(grid)
        }
        .await;
        end(c, true, out).await
    }

    pub(crate) async fn write(&self, q: &Parsed, expected: Option<u64>) -> Result<Outcome> {
        if q.no_transaction {
            // 用预处理协议，服务器同样会拒绝一次多条
            self.client
                .lock()
                .await
                .execute(&q.sql, &[])
                .await
                .map_err(err)?;
            return Ok(Outcome { affected: None });
        }
        let guard = self.begin(false).await?;
        let c: &Client = &guard;
        let out = async {
            let stmt = c.prepare(&q.sql).await.map_err(err)?;
            if !stmt.params().is_empty() {
                return Err("params".into());
            }
            let n = c.execute(&stmt, &[]).await.map_err(err)?;
            let affected = (!q.ddl).then_some(n);
            super::check_expected(expected, affected)?;
            Ok(Outcome { affected })
        }
        .await;
        end(c, false, out).await
    }

    pub(crate) async fn closed(&self) -> bool {
        // 拿不到锁说明正在执行，那就还活着
        self.client.try_lock().is_ok_and(|c| c.is_closed())
    }
}
