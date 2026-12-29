//! SQLite 用临时文件，随单元测试一起跑。
//! PostgreSQL / MySQL 需要真实服务，默认跳过。本机起一个一次性实例后：
//!   BRACE_TEST_PG=用户:密码@127.0.0.1:端口/库  BRACE_TEST_MYSQL=同上
//!   cargo test db:: -- --ignored
//! 测试会建表删表，不要指向有数据的库。
use super::*;

fn conf(engine: Engine, database: &str) -> DbConnection {
    serde_json::from_value(
        serde_json::json!({"id": "t", "name": "shop", "engine": engine, "database": database}),
    )
    .unwrap()
}

async fn open(conf: DbConnection, password: &str) -> Arc<Session> {
    let (s, info) = Session::connect(conf, password, None).await.unwrap();
    assert!(!info.version.is_empty() && !info.writable);
    Arc::new(s)
}

fn from_env(engine: Engine, var: &str) -> (DbConnection, String) {
    let v = std::env::var(var).unwrap_or_else(|_| panic!("需要环境变量 {var}"));
    let (login, rest) = v.split_once('@').unwrap();
    let (user, password) = login.split_once(':').unwrap();
    let (addr, db) = rest.split_once('/').unwrap();
    let (host, port) = addr.split_once(':').unwrap();
    let mut c = conf(engine, db);
    c.host = host.into();
    c.port = port.parse().unwrap();
    c.user = user.into();
    (c, password.into())
}

async fn rows(s: &Session, sql: &str) -> Grid {
    match s.run(sql).await.unwrap_or_else(|e| panic!("{sql}: {e}")) {
        RunResult::Rows { grid, .. } => grid,
        r => panic!("{r:?}"),
    }
}

/// 确认后执行，expected 取预先统计的结果
async fn apply(s: &Session, sql: &str) -> Result<Option<u64>> {
    match s.run(sql).await? {
        RunResult::Confirm { count, .. } => s.write(sql, count, "").await.map(|w| w.affected),
        r => panic!("{r:?}"),
    }
}

fn cell(g: &Grid) -> &str {
    g.rows[0][0].as_deref().unwrap()
}

const MY_SERIES: &str = "SELECT a.n * 1000 + b.n AS i FROM (SELECT row_number() OVER () n FROM information_schema.columns LIMIT 20) a, (SELECT row_number() OVER () n FROM information_schema.columns LIMIT 1000) b";
const MY_SLOW: &str = "SELECT count(*) FROM information_schema.collations a, information_schema.collations b, information_schema.collations c, information_schema.collations d";

/// 三种数据库共同的约定
async fn contract(s: Arc<Session>, series: &str, slow: &str) {
    // 没允许写入时一律拦下
    assert_eq!(
        s.run("CREATE TABLE brace_t (id int)").await.unwrap_err(),
        "readOnly"
    );
    assert_eq!(
        s.write("DELETE FROM brace_t", Some(0), "")
            .await
            .unwrap_err(),
        "readOnly"
    );
    s.writable.store(true, Ordering::Relaxed);

    for sql in [
        "DROP VIEW IF EXISTS brace_v",
        "DROP TABLE IF EXISTS brace_t",
    ] {
        apply(&s, sql).await.unwrap();
    }
    // MySQL 的回滚断言需要事务表，不能依赖服务器的默认引擎。
    let create =
        "CREATE TABLE brace_t (id int PRIMARY KEY, name varchar(40), amount numeric(12,2))";
    let engine = if s.dialect() == Dialect::My {
        " ENGINE=InnoDB"
    } else {
        ""
    };
    apply(&s, &format!("{create}{engine}")).await.unwrap();
    apply(&s, "CREATE INDEX brace_i ON brace_t (name, amount)")
        .await
        .unwrap();
    apply(&s, "CREATE VIEW brace_v AS SELECT id FROM brace_t")
        .await
        .unwrap();
    assert_eq!(
        apply(
            &s,
            "INSERT INTO brace_t VALUES (1,'林若溪',10.50),(2,'b',NULL),(3,'c',3)"
        )
        .await
        .unwrap(),
        Some(3)
    );

    let g = rows(
        &s,
        "SELECT id, name, amount FROM brace_t ORDER BY id; -- 末尾分号和注释",
    )
    .await;
    assert_eq!(
        g.columns.iter().map(|c| c.numeric).collect::<Vec<_>>(),
        [true, false, true]
    );
    assert_eq!(g.rows[0][1].as_deref(), Some("林若溪"));
    assert_eq!(g.rows[1][2], None);
    assert!(!g.truncated);

    // 预先统计、行数核对
    match s
        .run("UPDATE brace_t SET name = 'x' WHERE id < 3")
        .await
        .unwrap()
    {
        RunResult::Confirm {
            count, whole_table, ..
        } => assert_eq!((count, whole_table), (Some(2), false)),
        r => panic!("{r:?}"),
    }
    let stale = s
        .write("UPDATE brace_t SET name = 'x' WHERE id < 3", Some(1), "")
        .await
        .unwrap_err();
    assert_eq!(stale, "mismatch:1:2");
    assert_eq!(
        cell(&rows(&s, "SELECT count(*) FROM brace_t WHERE name = 'x'").await),
        "0",
        "对不上就该回滚"
    );
    assert_eq!(
        s.write("DELETE FROM brace_t", None, "").await.unwrap_err(),
        "count"
    );
    // 值没变的行也算匹配到，两边口径要一致
    assert_eq!(
        apply(&s, "UPDATE brace_t SET name = 'c' WHERE id = 3")
            .await
            .unwrap(),
        Some(1)
    );

    // 出错后连接仍可用
    assert!(s.run("SELECT nope FROM brace_t").await.is_err());
    assert!(apply(&s, "INSERT INTO brace_t VALUES (1,'dup',1)")
        .await
        .is_err());
    assert_eq!(s.run("SELECT 1; SELECT 2").await.unwrap_err(), "multiple");

    // 自动上限；自己写了 LIMIT 就按自己的来
    let g = rows(&s, series).await;
    assert_eq!((g.rows.len(), g.truncated), (AUTO_LIMIT, true));
    let g = rows(&s, &format!("{series} LIMIT 700")).await;
    assert_eq!((g.rows.len(), g.truncated), (700, false));
    let g = rows(&s, &format!("{series} LIMIT 15000")).await;
    assert_eq!((g.rows.len(), g.truncated), (MAX_ROWS, true));
    assert_eq!(cell(&rows(&s, "SELECT count(*) FROM brace_t").await), "3");

    // 取消只停这一条，之后还能接着用
    let (a, sql) = (s.clone(), slow.to_string());
    let start = Instant::now();
    let job = tokio::spawn(async move { a.run(&sql).await.map(|_| ()) });
    tokio::time::sleep(Duration::from_millis(400)).await;
    s.cancel.notify_waiters();
    assert_eq!(job.await.unwrap().unwrap_err(), "cancelled");
    assert!(start.elapsed() < Duration::from_secs(5));
    assert_eq!(cell(&rows(&s, "SELECT count(*) FROM brace_t").await), "3");

    // 表结构
    let objects = s.objects().await.unwrap();
    let find = |n: &str| objects.iter().find(|o| o.name == n).unwrap();
    assert!(!find("brace_t").view && find("brace_v").view);
    let schema = find("brace_t").schema.clone();
    assert!(s.schemas().await.unwrap().contains(&schema));
    let t = s.table(&schema, "brace_t").await.unwrap();
    assert_eq!(
        t.columns
            .iter()
            .map(|c| (c.name.as_str(), c.primary, c.nullable))
            .collect::<Vec<_>>(),
        [
            ("id", true, false),
            ("name", false, true),
            ("amount", false, true)
        ]
    );
    let i = t.indexes.iter().find(|i| i.name == "brace_i").unwrap();
    assert_eq!((i.columns.as_str(), i.unique), ("name, amount", false));
    assert!(
        t.ddl.contains("CREATE TABLE") && t.ddl.contains("amount"),
        "{}",
        t.ddl
    );
    assert_eq!(rows(&s, &t.select).await.rows.len(), 3);
    assert!(s
        .table(&schema, "brace_v")
        .await
        .unwrap()
        .ddl
        .to_uppercase()
        .contains("VIEW"));
    assert_eq!(s.table(&schema, "no'; drop").await.unwrap_err(), "noTable");
    assert!(s
        .outline()
        .await
        .unwrap()
        .iter()
        .any(|o| o.1 == "brace_t" && o.2 == ["id", "name", "amount"]));

    assert_eq!(apply(&s, "DELETE FROM brace_t").await.unwrap(), Some(3));
}

#[tokio::test]
async fn sqlite_contract() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("数据 库.db");
    // 路径不存在时报错，不建空库
    assert!(
        Session::connect(conf(Engine::Sqlite, path.to_str().unwrap()), "", None)
            .await
            .is_err()
    );
    assert!(!path.exists());
    std::fs::write(
        &path,
        "not a database, just some text that is long enough to be read",
    )
    .unwrap();
    assert!(
        Session::connect(conf(Engine::Sqlite, path.to_str().unwrap()), "", None)
            .await
            .is_err()
    );
    std::fs::write(&path, "").unwrap();

    let s = open(conf(Engine::Sqlite, path.to_str().unwrap()), "").await;
    let series = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 20000) SELECT i FROM n";
    let slow =
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT count(*) FROM n";
    contract(s.clone(), series, slow).await;
    apply(&s, "CREATE TABLE g (a INTEGER PRIMARY KEY, b AS (a + 1))")
        .await
        .unwrap();
    assert_eq!(
        s.table("main", "g")
            .await
            .unwrap()
            .columns
            .iter()
            .map(|c| c.generated)
            .collect::<Vec<_>>(),
        [false, true]
    );
    // 只读靠文件打开方式保证：PRAGMA 被归为读语句，也改不了库
    let _ = s.run("PRAGMA user_version = 7").await;
    assert_eq!(cell(&rows(&s, "PRAGMA user_version").await), "0");
}

#[test]
fn new_file_never_overwrites() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.db");
    create_file(&path).unwrap();
    std::fs::write(&path, "data").unwrap();
    assert_eq!(create_file(&path).unwrap_err(), "fileExists");
    assert_eq!(std::fs::read(&path).unwrap(), b"data");
}

#[tokio::test]
async fn production_needs_the_name() {
    let file = tempfile::NamedTempFile::new().unwrap();
    let mut c = conf(Engine::Sqlite, file.path().to_str().unwrap());
    c.environment = "production".into();
    let s = open(c, "").await;
    s.writable.store(true, Ordering::Relaxed);
    assert_eq!(
        s.write("CREATE TABLE t (id int)", None, "Shop")
            .await
            .unwrap_err(),
        "nameMismatch"
    );
    s.write("CREATE TABLE t (id int)", None, " shop ")
        .await
        .unwrap();
}

#[tokio::test]
#[ignore = "需要 BRACE_TEST_PG"]
async fn postgres_contract() {
    let (c, pw) = from_env(Engine::Postgres, "BRACE_TEST_PG");
    assert!(Session::connect(c.clone(), "wrong", None).await.is_err());
    let s = open(c, &pw).await;
    contract(
        s.clone(),
        "SELECT i FROM generate_series(1, 20000) i",
        "SELECT pg_sleep(30)",
    )
    .await;

    // 分类看不出来的写操作由只读事务拦住
    apply(&s, "CREATE OR REPLACE FUNCTION brace_f() RETURNS int LANGUAGE sql AS 'INSERT INTO brace_t VALUES (9) RETURNING id'").await.unwrap();
    assert!(s
        .run("SELECT brace_f()")
        .await
        .unwrap_err()
        .contains("read-only"));
    // 结构变更也在事务里
    assert!(apply(&s, "CREATE TABLE brace_t (id int)").await.is_err());
    let g = rows(&s, "SELECT true, now()::date, '\\x00ff'::bytea, array[1,2], '{\"a\":1}'::jsonb, 12345678901234567890.123").await;
    assert_eq!(g.rows[0][2].as_deref(), Some("\\x00ff"));
    assert_eq!(g.rows[0][5].as_deref(), Some("12345678901234567890.123"));
    assert!(!rows(&s, "EXPLAIN SELECT 1").await.rows.is_empty());
    assert!(!rows(&s, "SHOW server_version").await.rows.is_empty());

    apply(&s, "DROP TABLE IF EXISTS brace_child").await.unwrap();
    apply(&s, "CREATE TABLE brace_child (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, \"T id\" int NOT NULL DEFAULT 1 REFERENCES brace_t(id))").await.unwrap();
    apply(&s, "COMMENT ON COLUMN brace_child.id IS '编号'")
        .await
        .unwrap();
    let t = s.table("public", "brace_child").await.unwrap();
    assert_eq!(t.columns[1].references.as_deref(), Some("brace_t.id"));
    assert_eq!(t.columns[0].comment, "编号");
    assert!(t.columns[0].generated && !t.columns[1].generated);
    // 拼出来的 DDL 得真能执行
    apply(&s, "DROP TABLE brace_child").await.unwrap();
    apply(&s, &t.ddl)
        .await
        .unwrap_or_else(|e| panic!("{e}\n{}", t.ddl));
    apply(&s, "DROP TABLE brace_child").await.unwrap();

    // 建库不能放进事务
    apply(&s, "DROP DATABASE IF EXISTS brace_new")
        .await
        .unwrap();
    assert!(matches!(
        s.run("CREATE DATABASE brace_new").await.unwrap(),
        RunResult::Confirm {
            reversible: false,
            ..
        }
    ));
    apply(&s, "CREATE DATABASE brace_new").await.unwrap();
    assert!(apply(&s, "CREATE DATABASE brace_new")
        .await
        .unwrap_err()
        .contains("exists"));
    apply(&s, "DROP DATABASE brace_new").await.unwrap();
    // 界面表单拼出来的语句
    apply(&s, "CREATE TABLE \"public\".\"brace_form\" (\n  \"id\" BIGINT GENERATED BY DEFAULT AS IDENTITY NOT NULL,\n  \"at\" TIMESTAMPTZ DEFAULT now(),\n  PRIMARY KEY (\"id\")\n);").await.unwrap();
    apply(&s, "DROP TABLE brace_form").await.unwrap();

    // 服务器端断开后要报离线，而不是一直报看不懂的协议错误
    let _ = s.run("SELECT pg_terminate_backend(pg_backend_pid())").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(s.run("SELECT 1").await.unwrap_err(), "offline");
}

#[tokio::test]
#[ignore = "需要 BRACE_TEST_MYSQL"]
async fn mysql_contract() {
    let (c, pw) = from_env(Engine::Mysql, "BRACE_TEST_MYSQL");
    assert!(Session::connect(c.clone(), "wrong", None).await.is_err());
    let s = open(c.clone(), &pw).await;
    contract(s.clone(), MY_SERIES, MY_SLOW).await;

    let g = rows(&s, "SELECT cast('2026-12-24' AS date), cast('2026-12-24 01:02:03.5' AS datetime(1)), cast('-30:01:02' AS time), x'00ff', 18446744073709551615, json_object('a', 1), 1.10").await;
    let got: Vec<_> = g.rows[0].iter().map(|v| v.as_deref().unwrap()).collect();
    assert_eq!(
        got,
        [
            "2026-12-24",
            "2026-12-24 01:02:03.500000",
            "-30:01:02",
            "0x00ff",
            "18446744073709551615",
            "{\"a\": 1}",
            "1.10"
        ]
    );
    for sql in [
        "SHOW TABLES",
        "DESCRIBE brace_t",
        "EXPLAIN SELECT * FROM brace_t",
        "SHOW CREATE TABLE brace_t",
    ] {
        assert!(!rows(&s, sql).await.rows.is_empty(), "{sql}");
    }
    // 不支持事务的表回滚不了，必须说出来
    apply(&s, "DROP TABLE IF EXISTS brace_isam").await.unwrap();
    apply(&s, "CREATE TABLE brace_isam (id int) ENGINE=MyISAM")
        .await
        .unwrap();
    apply(&s, "INSERT INTO brace_isam VALUES (1),(2)")
        .await
        .unwrap();
    assert_eq!(
        s.write("DELETE FROM brace_isam", Some(1), "")
            .await
            .unwrap_err(),
        "notRolledBack:mismatch:1:2"
    );
    assert_eq!(
        cell(&rows(&s, "SELECT count(*) FROM brace_isam").await),
        "0",
        "MyISAM 的删除已生效，回滚失败提示必须和实际行数一致"
    );
    apply(&s, "DROP TABLE brace_isam").await.unwrap();
    assert!(matches!(
        s.run("DROP TABLE brace_t").await.unwrap(),
        RunResult::Confirm {
            reversible: false,
            ..
        }
    ));

    // 界面表单拼出来的语句
    apply(&s, "CREATE TABLE `brace_form` (\n  `id` BIGINT AUTO_INCREMENT NOT NULL,\n  `u` CHAR(36) DEFAULT (uuid()),\n  `at` DATETIME DEFAULT now(),\n  PRIMARY KEY (`id`)\n);").await.unwrap();
    apply(&s, "ALTER TABLE brace_form ADD g INT AS (1 + 1) STORED")
        .await
        .unwrap();
    let t = s.table(&c.database, "brace_form").await.unwrap();
    assert_eq!(
        t.columns.iter().map(|c| c.generated).collect::<Vec<_>>(),
        [false, false, false, true]
    );
    apply(&s, "DROP TABLE brace_form").await.unwrap();
    // 指定了库就只列它；没指定时空的库也要列出来
    assert_eq!(
        s.schemas().await.unwrap(),
        std::slice::from_ref(&c.database)
    );
    if std::env::var("BRACE_TEST_MYSQL_ROOT").is_ok() {
        let mut all = c.clone();
        all.user = "root".into();
        all.database = String::new();
        let all = open(all, "").await;
        all.writable.store(true, Ordering::Relaxed);
        apply(&all, "DROP DATABASE IF EXISTS brace_empty")
            .await
            .unwrap();
        apply(&all, "CREATE DATABASE `brace_empty` CHARACTER SET utf8mb4;")
            .await
            .unwrap();
        let list = all.schemas().await.unwrap();
        assert!(
            list.contains(&"brace_empty".into()) && !list.contains(&"mysql".into()),
            "{list:?}"
        );
        apply(&all, "DROP DATABASE brace_empty").await.unwrap();
    }

    // mysqld 自带自签名证书：仅加密能连，校验证书必须拒绝
    let mut e = c.clone();
    e.tls = Tls::Encrypt;
    let e = open(e, &pw).await;
    let g = rows(&e, "SHOW SESSION STATUS LIKE 'Ssl_cipher'").await;
    assert!(!g.rows[0][1].as_deref().unwrap().is_empty());
    let mut v = c;
    v.tls = Tls::Verify;
    assert!(Session::connect(v, &pw, None).await.is_err());

    let _ = s.run("KILL CONNECTION_ID()").await;
}

/// 经 SSH 隧道：查询、截断大结果、取消（取消要另开一条通道）都得能用
async fn tunnelled(mut c: DbConnection, pw: &str, series: &str, slow: &str) {
    c.ssh_session = "bastion".into();
    let ssh = crate::remote::protocol_tests::connected("bastion").await;
    let remotes = Remotes::default();
    let dbs = Databases::default();
    assert_eq!(find_ssh(&remotes, &dbs, &c).err().unwrap(), "sshNeeded");
    let s = Arc::new(Session::connect(c.clone(), pw, Some(ssh)).await.unwrap().0);
    dbs.0.lock().unwrap().insert("a".into(), s.clone());
    assert!(
        find_ssh(&remotes, &dbs, &c).unwrap().is_some(),
        "别的数据库标签已登录就直接借用"
    );
    assert_eq!(rows(&s, series).await.rows.len(), AUTO_LIMIT);
    assert_eq!(
        rows(&s, &format!("{series} LIMIT 15000")).await.rows.len(),
        MAX_ROWS
    );
    let (a, sql) = (s.clone(), slow.to_string());
    let job = tokio::spawn(async move { a.run(&sql).await.map(|_| ()) });
    tokio::time::sleep(Duration::from_millis(400)).await;
    s.cancel.notify_waiters();
    assert_eq!(job.await.unwrap().unwrap_err(), "cancelled");
    assert_eq!(cell(&rows(&s, "SELECT 1").await), "1");
    // 目标端口没人监听时，报的是隧道的错
    c.port = 1;
    let ssh = crate::remote::protocol_tests::connected("bastion").await;
    assert!(Session::connect(c, pw, Some(ssh))
        .await
        .err()
        .unwrap()
        .starts_with("tunnel"));
}

#[tokio::test]
#[ignore = "需要 BRACE_TEST_PG"]
async fn postgres_over_ssh() {
    let (c, pw) = from_env(Engine::Postgres, "BRACE_TEST_PG");
    tunnelled(
        c,
        &pw,
        "SELECT i FROM generate_series(1, 20000) i",
        "SELECT pg_sleep(30)",
    )
    .await;
}

/// 服务器用自签名证书：仅加密能连，校验证书必须拒绝
#[tokio::test]
#[ignore = "需要 BRACE_TEST_PG_TLS"]
async fn postgres_tls_modes() {
    let (mut c, pw) = from_env(Engine::Postgres, "BRACE_TEST_PG_TLS");
    c.tls = Tls::Encrypt;
    assert_eq!(
        cell(&rows(&*open(c.clone(), &pw).await, "SELECT 1").await),
        "1"
    );
    c.tls = Tls::Verify;
    assert!(Session::connect(c, &pw, None).await.is_err());
}

#[tokio::test]
#[ignore = "需要 BRACE_TEST_MYSQL"]
async fn mysql_over_ssh() {
    let (c, pw) = from_env(Engine::Mysql, "BRACE_TEST_MYSQL");
    tunnelled(c, &pw, MY_SERIES, MY_SLOW).await;
}

#[test]
fn tls_defaults() {
    let mut c = conf(Engine::Postgres, "");
    for (host, want) in [
        ("localhost", Tls::Off),
        ("127.0.0.1", Tls::Off),
        ("::1", Tls::Off),
        ("10.0.4.12", Tls::Verify),
        ("127.0.0.1.evil.com", Tls::Verify),
    ] {
        c.host = host.into();
        assert!(c.tls() == want, "{host}");
    }
    c.ssh_session = "s".into();
    assert!(c.tls() == Tls::Off);
    c.tls = Tls::Verify;
    assert!(c.tls() == Tls::Verify);
}

#[test]
fn config_defaults_to_safe_and_reports_damage() {
    let c = conf(Engine::Mysql, "");
    assert!(c.read_only && c.auto_limit);
    // 密码没有字段可放，前端误传也不会落盘
    let c: DbConnection =
        serde_json::from_str(r#"{"id":"1","engine":"mysql","password":"hunter2"}"#).unwrap();
    assert!(!serde_json::to_string(&c).unwrap().contains("hunter2"));

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("databases.json");
    assert!(read_list::<DbConnection>(&path).unwrap().is_empty());
    write_list(&path, &[c]).unwrap();
    assert_eq!(read_list::<DbConnection>(&path).unwrap().len(), 1);
    std::fs::write(&path, "[{").unwrap();
    assert!(read_list::<DbConnection>(&path).is_err());
}

#[test]
fn outline_is_capped() {
    let many: Vec<Outline> = (0..5000)
        .map(|i| {
            (
                "public".into(),
                format!("t{i}"),
                vec!["id".into(), "name".into()],
            )
        })
        .collect();
    let (text, partial) = outline_text(&many);
    assert!(partial && text.len() <= OUTLINE_MAX && text.starts_with("public.t0(id, name)\n"));
}
