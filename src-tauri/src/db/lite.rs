//! SQLite。每次操作单独打开文件：读用只读方式打开，写才用读写方式，
//! 「只读」由文件打开方式保证，不依赖语句分类。
use super::{
    err, sql::Parsed, Col, ColumnInfo, Grid, IndexInfo, Object, Outcome, Outline, Result,
    TableInfo, MAX_BYTES,
};
use rusqlite::{params, types::ValueRef, Connection, InterruptHandle, OpenFlags};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

pub(crate) struct Lite {
    path: PathBuf,
    running: Arc<Mutex<Option<InterruptHandle>>>,
}

fn open(path: &PathBuf, write: bool) -> Result<Connection> {
    // 不带 CREATE：路径写错时应当报错，而不是悄悄建一个空库
    let mode = if write {
        OpenFlags::SQLITE_OPEN_READ_WRITE
    } else {
        OpenFlags::SQLITE_OPEN_READ_ONLY
    };
    let c =
        Connection::open_with_flags(path, mode | OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(err)?;
    c.busy_timeout(Duration::from_secs(5)).map_err(err)?;
    // 库文件可能来自别处，别让里面的视图和触发器调用有副作用的函数
    c.pragma_update(None, "trusted_schema", false)
        .map_err(err)?;
    Ok(c)
}

pub(crate) fn quote(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn text(v: ValueRef) -> Option<String> {
    Some(match v {
        ValueRef::Null => return None,
        ValueRef::Integer(n) => n.to_string(),
        ValueRef::Real(n) => n.to_string(),
        ValueRef::Text(b) => String::from_utf8_lossy(b).into_owned(),
        ValueRef::Blob(b) => super::hex(b),
    })
}

fn read_grid(c: &Connection, sql: &str, limit: usize) -> Result<Grid> {
    let mut stmt = c.prepare(sql).map_err(err)?;
    let mut columns: Vec<Col> = stmt
        .column_names()
        .map(|n| Col {
            name: n.into(),
            numeric: false,
        })
        .collect();
    let mut kinds = vec![(false, true); columns.len()]; // (见过值, 全是数字)
    let mut rows = stmt.raw_query();
    let (mut out, mut bytes, mut truncated) = (Vec::new(), 0, false);
    while let Some(row) = rows.next().map_err(err)? {
        if out.len() == limit || bytes > MAX_BYTES {
            truncated = true;
            break;
        }
        let mut line = Vec::with_capacity(columns.len());
        for (i, kind) in kinds.iter_mut().enumerate() {
            let v = row.get_ref(i).map_err(err)?;
            if !matches!(v, ValueRef::Null) {
                kind.0 = true;
                kind.1 &= matches!(v, ValueRef::Integer(_) | ValueRef::Real(_));
            }
            let v = text(v);
            bytes += v.as_ref().map_or(0, String::len);
            line.push(v);
        }
        out.push(line);
    }
    for (c, k) in columns.iter_mut().zip(kinds) {
        c.numeric = k.0 && k.1;
    }
    Ok(Grid {
        columns,
        rows: out,
        truncated,
    })
}

impl Lite {
    pub(crate) fn new(path: &str) -> Self {
        Self {
            path: path.into(),
            running: Default::default(),
        }
    }

    async fn with<T: Send + 'static>(
        &self,
        write: bool,
        f: impl FnOnce(&mut Connection) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let (path, running) = (self.path.clone(), self.running.clone());
        tokio::task::spawn_blocking(move || {
            let mut c = open(&path, write)?;
            *running.lock().map_err(err)? = Some(c.get_interrupt_handle());
            let out = f(&mut c);
            *running.lock().map_err(err)? = None;
            out
        })
        .await
        .map_err(err)?
    }

    pub(crate) fn interrupt(&self) {
        if let Ok(guard) = self.running.lock() {
            if let Some(h) = guard.as_ref() {
                h.interrupt();
            }
        }
    }

    pub(crate) async fn version(&self) -> Result<String> {
        self.with(false, |c| {
            // 只打开不读，非数据库文件也不会报错；读一下文件头才算数
            c.query_row("SELECT count(*) FROM sqlite_schema", [], |_| Ok(()))
                .map_err(err)?;
            Ok(format!("SQLite {}", rusqlite::version()))
        })
        .await
    }

    pub(crate) async fn objects(&self) -> Result<Vec<Object>> {
        self.with(false, |c| {
            let mut s = c
                .prepare("SELECT name, type FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")
                .map_err(err)?;
            let rows = s
                .query_map([], |r| {
                    Ok(Object { schema: "main".into(), name: r.get(0)?, view: r.get::<_, String>(1)? == "view", rows: None })
                })
                .map_err(err)?;
            rows.collect::<std::result::Result<_, _>>().map_err(err)
        })
        .await
    }

    pub(crate) async fn outline(&self) -> Result<Vec<Outline>> {
        self.with(false, |c| {
            let mut s = c
                .prepare("SELECT m.name, p.name FROM sqlite_schema m JOIN pragma_table_info(m.name) p WHERE m.type IN ('table','view') AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY m.name, p.cid")
                .map_err(err)?;
            let rows = s
                .query_map([], |r| Ok((String::new(), r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                .map_err(err)?;
            Ok(super::group_outline(rows.collect::<std::result::Result<Vec<_>, _>>().map_err(err)?))
        })
        .await
    }

    pub(crate) async fn table(&self, name: &str) -> Result<TableInfo> {
        let name = name.to_string();
        self.with(false, move |c| {
            let sql = |e: rusqlite::Error| err(e);
            let mut fks = std::collections::HashMap::new();
            let mut s = c.prepare("SELECT \"from\", \"table\", \"to\" FROM pragma_foreign_key_list(?)").map_err(sql)?;
            let mut q = s.query(params![name]).map_err(sql)?;
            while let Some(r) = q.next().map_err(sql)? {
                let to: Option<String> = r.get(2).map_err(sql)?;
                let table: String = r.get(1).map_err(sql)?;
                fks.insert(r.get::<_, String>(0).map_err(sql)?, to.map_or(table.clone(), |c| format!("{table}.{c}")));
            }
            let mut s = c
                .prepare("SELECT name, type, \"notnull\", dflt_value, pk, hidden FROM pragma_table_xinfo(?) WHERE hidden <> 1")
                .map_err(sql)?;
            let columns = s
                .query_map(params![name], |r| {
                    let n: String = r.get(0)?;
                    let pk = r.get::<_, i64>(4)? > 0;
                    Ok(ColumnInfo {
                        references: fks.get(&n).cloned(),
                        name: n,
                        kind: r.get(1)?,
                        nullable: r.get::<_, i64>(2)? == 0 && !pk,
                        default: r.get(3)?,
                        primary: pk,
                        generated: r.get::<_, i64>(5)? > 0,
                        comment: String::new(),
                    })
                })
                .map_err(sql)?
                .collect::<std::result::Result<Vec<_>, _>>()
                .map_err(sql)?;
            let mut s = c
                .prepare("SELECT l.name, l.\"unique\", (SELECT group_concat(coalesce(i.name, '(expr)'), ', ') FROM pragma_index_info(l.name) i) FROM pragma_index_list(?) l ORDER BY l.name")
                .map_err(sql)?;
            let indexes = s
                .query_map(params![name], |r| {
                    Ok(IndexInfo { name: r.get(0)?, unique: r.get(1)?, columns: r.get::<_, Option<String>>(2)?.unwrap_or_default(), method: "btree".into() })
                })
                .map_err(sql)?
                .collect::<std::result::Result<Vec<_>, _>>()
                .map_err(sql)?;
            let mut s = c
                .prepare("SELECT sql FROM sqlite_schema WHERE tbl_name = ? AND sql IS NOT NULL ORDER BY type NOT IN ('table','view'), name")
                .map_err(sql)?;
            let ddl = s
                .query_map(params![name], |r| Ok(r.get::<_, String>(0)? + ";"))
                .map_err(sql)?
                .collect::<std::result::Result<Vec<_>, _>>()
                .map_err(sql)?
                .join("\n\n");
            if columns.is_empty() {
                return Err("noTable".into());
            }
            Ok(TableInfo { select: format!("SELECT * FROM {}", quote(&name)), columns, indexes, ddl })
        })
        .await
    }

    pub(crate) async fn read(&self, q: &Parsed, limit: usize) -> Result<Grid> {
        let sql = q.sql.clone();
        self.with(false, move |c| read_grid(c, &sql, limit)).await
    }

    pub(crate) async fn write(&self, q: &Parsed, expected: Option<u64>) -> Result<Outcome> {
        let (sql, ddl) = (q.sql.clone(), q.ddl);
        self.with(true, move |c| {
            // 中途返回错误时 Transaction 析构会自动回滚
            let tx = c
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(err)?;
            {
                let mut stmt = tx.prepare(&sql).map_err(err)?;
                let mut rows = stmt.raw_query();
                while rows.next().map_err(err)?.is_some() {}
            }
            let affected = if ddl { None } else { Some(tx.changes()) };
            super::check_expected(expected, affected)?;
            tx.commit().map_err(err)?;
            Ok(Outcome { affected })
        })
        .await
    }
}
