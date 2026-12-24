//! MySQL / MariaDB。查询在 READ ONLY 事务里走预处理协议：服务器会拒绝一次多条语句。
use super::{
    net::Dialer, sql::Parsed, Col, ColumnInfo, Grid, IndexInfo, Object, Outcome, Outline, Result,
    TableInfo, Tls, MAX_BYTES,
};
use mysql_async::{
    consts::{ColumnFlags, ColumnType},
    prelude::Queryable,
    Conn, Error, Opts, OptsBuilder, Params, SslOpts, Value,
};
use std::sync::atomic::{AtomicBool, Ordering};

pub(crate) struct My {
    conn: tokio::sync::Mutex<Conn>,
    id: u32,
    opts: OptsBuilder,
    dialer: Dialer,
    database: String,
    dead: AtomicBool,
}

fn err(e: Error) -> String {
    match e {
        Error::Server(e) => e.message,
        Error::Io(e) => format!("network: {e}"),
        e => e.to_string(),
    }
}

pub(crate) fn quote(name: &str) -> String {
    format!("`{}`", name.replace('`', "``"))
}

const NUMERIC: [ColumnType; 9] = [
    ColumnType::MYSQL_TYPE_TINY,
    ColumnType::MYSQL_TYPE_SHORT,
    ColumnType::MYSQL_TYPE_INT24,
    ColumnType::MYSQL_TYPE_LONG,
    ColumnType::MYSQL_TYPE_LONGLONG,
    ColumnType::MYSQL_TYPE_FLOAT,
    ColumnType::MYSQL_TYPE_DOUBLE,
    ColumnType::MYSQL_TYPE_DECIMAL,
    ColumnType::MYSQL_TYPE_NEWDECIMAL,
];

fn text(v: Value, kind: ColumnType) -> Option<String> {
    let frac = |us: u32| {
        if us > 0 {
            format!(".{us:06}")
        } else {
            String::new()
        }
    };
    Some(match v {
        Value::NULL => return None,
        // 二进制列（UUID、哈希）按文本显示是乱码
        Value::Bytes(b) => match String::from_utf8(b) {
            Ok(s) if !s.contains('\0') => s,
            Ok(s) => super::hex(s.as_bytes()),
            Err(e) => super::hex(e.as_bytes()),
        },
        Value::Int(n) => n.to_string(),
        Value::UInt(n) => n.to_string(),
        Value::Float(n) => n.to_string(),
        Value::Double(n) => n.to_string(),
        Value::Date(y, m, d, ..) if kind == ColumnType::MYSQL_TYPE_DATE => {
            format!("{y:04}-{m:02}-{d:02}")
        }
        Value::Date(y, m, d, h, i, s, us) => {
            format!("{y:04}-{m:02}-{d:02} {h:02}:{i:02}:{s:02}{}", frac(us))
        }
        Value::Time(neg, d, h, m, s, us) => {
            format!(
                "{}{:02}:{m:02}:{s:02}{}",
                if neg { "-" } else { "" },
                d * 24 + u32::from(h),
                frac(us)
            )
        }
    })
}

/// 取一个连接。隧道场景驱动只认主机名和端口，所以在本机开一个只接一次的转发口
async fn dial(dialer: &Dialer, opts: &OptsBuilder) -> Result<Conn> {
    let opts = match dialer.forward().await? {
        Some(port) => opts.clone().ip_or_hostname("127.0.0.1").tcp_port(port),
        None => opts
            .clone()
            .ip_or_hostname(dialer.host.clone())
            .tcp_port(dialer.port),
    };
    Conn::new(Opts::from(opts)).await.map_err(err)
}

type ColumnRow = (
    String,
    String,
    String,
    Option<String>,
    String,
    String,
    String,
);
type IndexRow = (String, u64, String, String);

impl My {
    pub(crate) async fn connect(
        dialer: Dialer,
        user: &str,
        password: &str,
        db: &str,
        tls: Tls,
    ) -> Result<Self> {
        let ssl = (tls != Tls::Off).then(|| {
            // 系统证书库 + 内置根证书：企业自建 CA 装进 Windows 后即可通过
            let roots = rustls_native_certs::load_native_certs().certs;
            let ssl = SslOpts::default()
                .with_danger_tls_hostname_override(Some(dialer.host.clone()))
                .with_root_certs(roots.into_iter().map(|c| c.to_vec().into()).collect());
            // 「仅加密」：只防旁听，不防冒充，界面上写明了区别
            let skip = tls == Tls::Encrypt;
            ssl.with_danger_accept_invalid_certs(skip)
                .with_danger_skip_domain_validation(skip)
        });
        if ssl.is_some() {
            // 驱动用进程级默认加密库，没装会 panic。重复安装返回 Err，无需处理
            let _ = rustls::crypto::ring::default_provider().install_default();
        }
        let opts = OptsBuilder::default()
            .user(Some(user))
            .pass((!password.is_empty()).then_some(password))
            .db_name((!db.is_empty()).then_some(db))
            .prefer_socket(false)
            // 让 UPDATE 返回「匹配到的行数」而不是「值真的变了的行数」，才能和预先统计的对上
            .client_found_rows(true)
            .stmt_cache_size(0)
            .ssl_opts(ssl);
        let conn = dial(&dialer, &opts).await?;
        Ok(Self {
            id: conn.id(),
            conn: conn.into(),
            opts,
            dialer,
            database: db.into(),
            dead: AtomicBool::new(false),
        })
    }

    pub(crate) async fn interrupt(&self) -> Result<()> {
        let mut c = dial(&self.dialer, &self.opts).await?;
        // 用完直接丢弃，驱动会在后台关掉它
        c.query_drop(format!("KILL QUERY {}", self.id))
            .await
            .map_err(err)
    }

    fn note<T>(&self, r: std::result::Result<T, Error>) -> Result<T> {
        if matches!(r, Err(Error::Io(_))) {
            self.dead.store(true, Ordering::Relaxed);
        }
        r.map_err(err)
    }

    pub(crate) fn closed(&self) -> bool {
        self.dead.load(Ordering::Relaxed)
    }

    pub(crate) async fn info(&self) -> Result<(String, String, String)> {
        let mut c = self.conn.lock().await;
        let r: Option<(String, Option<String>, String)> = self.note(
            c.query_first("SELECT version(), database(), @@session.time_zone")
                .await,
        )?;
        let (version, db, zone) = r.ok_or("offline")?;
        let name = if version.contains("MariaDB") {
            "MariaDB"
        } else {
            "MySQL"
        };
        Ok((
            format!("{name} {}", version.split('-').next().unwrap_or("")),
            db.unwrap_or_default(),
            zone,
        ))
    }

    /// 没指定数据库时列出全部，系统库除外
    const SCOPE: &'static str =
        "((? <> '' AND table_schema = ?) OR (? = '' AND table_schema NOT IN ('mysql','sys','information_schema','performance_schema')))";

    fn scope(&self) -> (String, String, String) {
        (
            self.database.clone(),
            self.database.clone(),
            self.database.clone(),
        )
    }

    pub(crate) async fn schemas(&self) -> Result<Vec<String>> {
        let mut c = self.conn.lock().await;
        let sql = format!("SELECT table_schema FROM (SELECT schema_name AS table_schema FROM information_schema.schemata) s WHERE {} ORDER BY 1", Self::SCOPE);
        self.note(c.exec(sql, self.scope()).await)
    }

    pub(crate) async fn objects(&self) -> Result<Vec<Object>> {
        let mut c = self.conn.lock().await;
        let sql = format!("SELECT table_schema, table_name, table_type, table_rows FROM information_schema.tables WHERE {} ORDER BY 1, 2 LIMIT 10000", Self::SCOPE);
        let rows: Vec<(String, String, String, Option<u64>)> =
            self.note(c.exec(sql, self.scope()).await)?;
        Ok(rows
            .into_iter()
            .map(|(schema, name, kind, rows)| Object {
                schema,
                name,
                view: kind.contains("VIEW"),
                rows,
            })
            .collect())
    }

    pub(crate) async fn outline(&self) -> Result<Vec<Outline>> {
        let mut c = self.conn.lock().await;
        let sql = format!("SELECT table_schema, table_name, column_name FROM information_schema.columns WHERE {} ORDER BY 1, 2, ordinal_position LIMIT 20000", Self::SCOPE);
        Ok(super::group_outline(
            self.note(c.exec(sql, self.scope()).await)?,
        ))
    }

    pub(crate) async fn table(&self, schema: &str, name: &str) -> Result<TableInfo> {
        let mut c = self.conn.lock().await;
        let key = (schema, name);
        let rows: Vec<ColumnRow> = self.note(
            c.exec(
                "SELECT column_name, column_type, is_nullable, column_default, column_key, extra, column_comment
                 FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position",
                key,
            )
            .await,
        )?;
        if rows.is_empty() {
            return Err("noTable".into());
        }
        let fks: Vec<(String, String)> = self.note(
            c.exec(
                "SELECT column_name, concat(referenced_table_name, '.', referenced_column_name)
                 FROM information_schema.key_column_usage WHERE table_schema = ? AND table_name = ? AND referenced_table_name IS NOT NULL",
                key,
            )
            .await,
        )?;
        let columns = rows
            .into_iter()
            .map(
                |(name, kind, nullable, default, key, extra, comment)| ColumnInfo {
                    references: fks.iter().find(|f| f.0 == name).map(|f| f.1.clone()),
                    kind,
                    nullable: nullable == "YES",
                    default: if extra.contains("auto_increment") {
                        Some("auto_increment".into())
                    } else {
                        default
                    },
                    primary: key == "PRI",
                    // DEFAULT_GENERATED 只是表达式默认值，照样能写
                    generated: extra.contains("VIRTUAL")
                        || extra.contains("STORED")
                        || extra.contains("PERSISTENT"),
                    comment,
                    name,
                },
            )
            .collect();
        let rows: Vec<IndexRow> = self.note(
            c.exec(
                "SELECT index_name, max(non_unique), lower(max(index_type)), group_concat(coalesce(column_name, '(expr)') ORDER BY seq_in_index SEPARATOR ', ')
                 FROM information_schema.statistics WHERE table_schema = ? AND table_name = ? GROUP BY index_name ORDER BY index_name <> 'PRIMARY', index_name",
                key,
            )
            .await,
        )?;
        let indexes = rows
            .into_iter()
            .map(|(name, non_unique, method, columns)| IndexInfo {
                name,
                unique: non_unique == 0,
                method,
                columns,
            })
            .collect();
        let full = format!("{}.{}", quote(schema), quote(name));
        let ddl: Option<mysql_async::Row> =
            self.note(c.query_first(format!("SHOW CREATE TABLE {full}")).await)?;
        let ddl = ddl.and_then(|r| r.get::<String, _>(1)).unwrap_or_default();
        Ok(TableInfo {
            select: format!("SELECT * FROM {full}"),
            columns,
            indexes,
            ddl,
        })
    }

    async fn fetch(&self, c: &mut Conn, sql: &str, limit: usize) -> Result<Grid> {
        let mut result = match c.exec_iter(sql, ()).await {
            // 个别语句不支持预处理（1295）。能报这个错说明服务器已经按单条语句解析过
            Err(Error::Server(e)) if e.code == 1295 => return self.fetch_text(c, sql, limit).await,
            r => self.note(r)?,
        };
        let mut grid = Grid {
            columns: describe(result.columns_ref()),
            rows: vec![],
            truncated: false,
        };
        let kinds: Vec<_> = result
            .columns_ref()
            .iter()
            .map(|c| c.column_type())
            .collect();
        let mut bytes = 0;
        while let Some(row) = self.note(result.next().await)? {
            if grid.rows.len() == limit || bytes > MAX_BYTES {
                grid.truncated = true;
                break;
            }
            grid.rows.push(cells(row, &kinds, &mut bytes));
        }
        if grid.truncated {
            // 协议要求把剩下的行读完才能发下一条。让服务器停下来，免得白拉一整张大表
            self.interrupt().await?;
        }
        match result.drop_result().await {
            // 1317：查询被中断，正是上面要的效果
            Err(Error::Server(e)) if grid.truncated && e.code == 1317 => {}
            r => self.note(r)?,
        }
        Ok(grid)
    }

    async fn fetch_text(&self, c: &mut Conn, sql: &str, limit: usize) -> Result<Grid> {
        let mut result = self.note(c.query_iter(sql).await)?;
        let mut grid = Grid {
            columns: describe(result.columns_ref()),
            rows: vec![],
            truncated: false,
        };
        let kinds: Vec<_> = result
            .columns_ref()
            .iter()
            .map(|c| c.column_type())
            .collect();
        let mut bytes = 0;
        let rows: Vec<mysql_async::Row> = self.note(result.collect().await)?;
        self.note(result.drop_result().await)?;
        grid.truncated = rows.len() > limit;
        grid.rows = rows
            .into_iter()
            .take(limit)
            .map(|r| cells(r, &kinds, &mut bytes))
            .collect();
        Ok(grid)
    }

    pub(crate) async fn read(&self, q: &Parsed, limit: usize) -> Result<Grid> {
        let mut c = self.conn.lock().await;
        // 只对没写 LIMIT 的顶层 SELECT 生效，服务器自己会提前停下
        self.note(
            c.query_drop(format!("SET SESSION sql_select_limit = {}", limit + 1))
                .await,
        )?;
        self.note(c.query_drop("START TRANSACTION READ ONLY").await)?;
        let out = self.fetch(&mut c, &q.sql, limit).await;
        let end = self.note(c.query_drop("ROLLBACK").await);
        out.and_then(|g| end.map(|_| g))
    }

    pub(crate) async fn write(&self, q: &Parsed, expected: Option<u64>) -> Result<Outcome> {
        let mut c = self.conn.lock().await;
        self.note(c.query_drop("SET SESSION sql_select_limit = DEFAULT").await)?;
        self.note(c.query_drop("START TRANSACTION").await)?;
        let done = match c.exec_iter(q.sql.as_str(), Params::Empty).await {
            Err(Error::Server(e)) if e.code == 1295 => self
                .note(c.query_drop(q.sql.as_str()).await)
                .map(|_| c.affected_rows()),
            Err(e) => self.note(Err(e)),
            Ok(r) => {
                let n = r.affected_rows();
                self.note(r.drop_result().await).map(|_| n)
            }
        };
        let affected = done.and_then(|n| {
            let n = (!q.ddl).then_some(n);
            super::check_expected(expected, n).map(|_| n)
        });
        match affected {
            Ok(affected) => {
                c.query_drop("COMMIT").await.map_err(|e| match e {
                    Error::Server(e) => e.message,
                    e => {
                        self.dead.store(true, Ordering::Relaxed);
                        eprintln!("mysql commit: {e}");
                        "commitUnknown".into()
                    }
                })?;
                Ok(Outcome { affected })
            }
            Err(why) => {
                self.note(c.query_drop("ROLLBACK").await)?;
                // MyISAM 之类不支持事务的表改了就回不来，服务器用 1196 告警说明这一点
                let warnings: Vec<(String, u32, String)> =
                    self.note(c.query("SHOW WARNINGS").await)?;
                if warnings.iter().any(|w| w.1 == 1196) {
                    return Err(format!("notRolledBack:{why}"));
                }
                Err(why)
            }
        }
    }
}

fn describe(columns: &[mysql_async::Column]) -> Vec<Col> {
    columns
        .iter()
        .map(|c| Col {
            name: c.name_str().into_owned(),
            // ENUM / SET 也带数字标志，只认类型
            numeric: NUMERIC.contains(&c.column_type())
                && !c.flags().contains(ColumnFlags::ENUM_FLAG),
        })
        .collect()
}

fn cells(row: mysql_async::Row, kinds: &[ColumnType], bytes: &mut usize) -> Vec<Option<String>> {
    row.unwrap()
        .into_iter()
        .zip(kinds)
        .map(|(v, k)| {
            let v = text(v, *k);
            *bytes += v.as_ref().map_or(0, String::len);
            v
        })
        .collect()
}
