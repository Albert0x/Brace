//! SQL 的词法扫描和分类。只回答三个问题：是不是一条语句、会不会改东西、能不能先数出影响几行。
//!
//! 这不是解析器，也不是安全边界的全部：读语句还会放进数据库自己的只读事务里执行，
//! 这里判断失误时由数据库兜底。所以拿不准的一律当成写语句，让用户确认。

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Dialect {
    Pg,
    My,
    Lite,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Kind {
    Word,
    Other, // 引号标识符、字符串、数字：内容和分类无关
    Punct(u8),
}

#[derive(Debug)]
struct Tok {
    kind: Kind,
    start: usize,
    end: usize,
    depth: usize,
}

#[derive(Debug, PartialEq)]
pub(crate) struct Parsed {
    /// 去掉首尾空白、注释和末尾分号后的语句
    pub sql: String,
    pub verb: String,
    pub write: bool,
    /// 结构变更等非 DML 写操作
    pub ddl: bool,
    /// PostgreSQL 不允许在事务里执行的建库、删库
    pub no_transaction: bool,
    /// 能放进游标分批取的查询
    pub select: bool,
    /// 自己写了 LIMIT / FETCH
    pub limited: bool,
    /// UPDATE / DELETE 没有 WHERE
    pub whole_table: bool,
    /// 单表 UPDATE / DELETE 的等价计数语句
    pub count: Option<String>,
}

fn is_word(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b >= 0x80
}

/// 从 i 处的引号扫到配对的引号之后。成对的引号是转义，backslash 决定反斜杠算不算转义
fn quoted(b: &[u8], mut i: usize, close: u8, backslash: bool) -> Result<usize, String> {
    i += 1;
    while i < b.len() {
        if backslash && b[i] == b'\\' {
            i += 2;
        } else if b[i] == close {
            if b.get(i + 1) == Some(&close) {
                i += 2;
            } else {
                return Ok(i + 1);
            }
        } else {
            i += 1;
        }
    }
    Err("unterminated".into())
}

fn lex(sql: &str, d: Dialect) -> Result<Vec<Tok>, String> {
    let b = sql.as_bytes();
    let (mut i, mut depth) = (0, 0usize);
    let mut out = Vec::new();
    while i < b.len() {
        let c = b[i];
        let next = b.get(i + 1).copied().unwrap_or(0);
        if c.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        // MySQL 的 -- 后面必须跟空白才是注释，5--3 是减负三。照搬标准规则会把后半截代码看漏
        let dashes = c == b'-'
            && next == b'-'
            && (d != Dialect::My || b.get(i + 2).is_none_or(|x| x.is_ascii_whitespace()));
        if dashes || (d == Dialect::My && c == b'#') {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if c == b'/' && next == b'*' {
            // /*! ... */ 在 MySQL / MariaDB 里会被执行，不能当注释跳过
            if d == Dialect::My && (b.get(i + 2) == Some(&b'!') || b[i + 2..].starts_with(b"M!")) {
                return Err("unsupported".into());
            }
            let mut level = 1;
            i += 2;
            while level > 0 {
                if i + 1 >= b.len() {
                    return Err("unterminated".into());
                }
                match (b[i], b[i + 1]) {
                    (b'*', b'/') => {
                        level -= 1;
                        i += 2;
                    }
                    (b'/', b'*') if d == Dialect::Pg => {
                        level += 1;
                        i += 2;
                    }
                    _ => i += 1,
                }
            }
            continue;
        }
        let start = i;
        let mut kind = Kind::Other;
        match c {
            b'\'' => i = quoted(b, i, c, d == Dialect::My)?,
            b'"' => i = quoted(b, i, c, d == Dialect::My)?,
            b'`' if d != Dialect::Pg => i = quoted(b, i, c, false)?,
            b'[' if d == Dialect::Lite => {
                i = start
                    + sql[start..]
                        .find(']')
                        .ok_or_else(|| "unterminated".to_string())?
                    + 1
            }
            b'$' if d == Dialect::Pg => {
                let tag = b[i + 1..]
                    .iter()
                    .position(|&x| x == b'$' || !is_word(x))
                    .filter(|&n| b[i + 1 + n] == b'$' && !next.is_ascii_digit());
                if let Some(n) = tag {
                    let body = i + n + 2;
                    let len = sql[body..]
                        .find(&sql[i..body])
                        .ok_or_else(|| "unterminated".to_string())?;
                    i = body + len + n + 2;
                } else {
                    i += 1;
                }
            }
            _ if is_word(c) => {
                // PG 的 E'..' 里反斜杠是转义
                if d == Dialect::Pg && (c | 32) == b'e' && next == b'\'' {
                    i = quoted(b, i + 1, b'\'', true)?;
                } else {
                    while i < b.len() && is_word(b[i]) {
                        i += 1;
                    }
                    if !c.is_ascii_digit() {
                        kind = Kind::Word;
                    }
                }
            }
            _ => {
                i += 1;
                kind = Kind::Punct(c);
                if c == b')' {
                    depth = depth.saturating_sub(1);
                }
            }
        }
        out.push(Tok {
            kind,
            start,
            end: i,
            depth,
        });
        if c == b'(' && kind == Kind::Punct(b'(') {
            depth += 1;
        }
    }
    Ok(out)
}

pub(crate) fn parse(sql: &str, d: Dialect) -> Result<Parsed, String> {
    let mut toks = lex(sql, d)?;
    while toks.last().is_some_and(|t| t.kind == Kind::Punct(b';')) {
        toks.pop();
    }
    if toks.iter().any(|t| t.kind == Kind::Punct(b';')) {
        return Err("multiple".into());
    }
    let (Some(first), Some(last)) = (toks.first(), toks.last()) else {
        return Err("empty".into());
    };
    let body = &sql[first.start..last.end];
    // 每个词的大写形式；非单词用空串占位，下标和 toks 对齐
    let words: Vec<String> = toks
        .iter()
        .map(|t| match t.kind {
            Kind::Word => sql[t.start..t.end].to_ascii_uppercase(),
            _ => String::new(),
        })
        .collect();
    let any = |list: &[&str]| words.iter().any(|w| list.contains(&w.as_str()));
    let top = |list: &[&str]| {
        toks.iter()
            .zip(&words)
            .any(|(t, w)| t.depth == 0 && list.contains(&w.as_str()))
    };
    let verb = words
        .iter()
        .find(|w| !w.is_empty())
        .cloned()
        .ok_or("unsupported")?;
    // 前面只允许左括号，例如 (SELECT …) UNION (SELECT …)
    let lead = words.iter().position(|w| *w == verb).unwrap_or(0);
    if toks[..lead].iter().any(|t| t.kind != Kind::Punct(b'(')) {
        return Err("unsupported".into());
    }

    let dml = ["INSERT", "UPDATE", "DELETE", "MERGE", "REPLACE"];
    let mut ddl = false;
    let write = match verb.as_str() {
        "SELECT" | "VALUES" | "TABLE" => any(&["INTO"]),
        "WITH" => any(&["INSERT", "UPDATE", "DELETE", "MERGE", "INTO"]),
        "SHOW" | "DESC" | "DESCRIBE" => false,
        "PRAGMA" if d == Dialect::Lite => false,
        // EXPLAIN ANALYZE 会真的执行后面的语句
        "EXPLAIN" => any(&["ANALYZE", "ANALYSE"]) && any(&[&dml[..], &["CREATE", "INTO"]].concat()),
        // 事务、会话状态由 Brace 管；COPY / LOAD 会读写服务器或本机文件
        "BEGIN" | "START" | "COMMIT" | "ROLLBACK" | "ABORT" | "END" | "SAVEPOINT" | "RELEASE"
        | "SET" | "RESET" | "USE" | "LOCK" | "UNLOCK" | "PREPARE" | "EXECUTE" | "DEALLOCATE"
        | "DISCARD" | "ATTACH" | "DETACH" | "COPY" | "LOAD" | "DELIMITER" | "LISTEN" | "XA" => {
            return Err("unsupported".into())
        }
        v => {
            ddl = !dml.contains(&v);
            true
        }
    };

    let no_transaction = d == Dialect::Pg
        && matches!(verb.as_str(), "CREATE" | "DROP")
        && words.get(lead + 1).is_some_and(|w| w == "DATABASE");
    let last_end = last.end;
    let (count, whole_table) = count_sql(sql, &toks, &words, lead, last_end);
    Ok(Parsed {
        sql: body.to_string(),
        select: !write && matches!(verb.as_str(), "SELECT" | "VALUES" | "TABLE" | "WITH"),
        limited: top(&["LIMIT", "FETCH"]),
        verb,
        write,
        ddl,
        no_transaction,
        whole_table,
        count,
    })
}

/// `UPDATE t SET … WHERE c` / `DELETE FROM t WHERE c` → `SELECT count(*) FROM t WHERE c`。
/// 多表、带 LIMIT、RETURNING 等形式不猜，返回 None，界面会写明没法预先统计
fn count_sql(
    sql: &str,
    toks: &[Tok],
    words: &[String],
    lead: usize,
    end: usize,
) -> (Option<String>, bool) {
    let at =
        |from: usize, w: &str| (from..toks.len()).find(|&i| toks[i].depth == 0 && words[i] == w);
    let (target, rest) = match words[lead].as_str() {
        "UPDATE" => match at(lead, "SET") {
            Some(set) => (lead + 1..set, set + 1),
            None => return (None, false),
        },
        "DELETE" if words.get(lead + 1).is_some_and(|w| w == "FROM") => {
            let stop = at(lead + 2, "WHERE").unwrap_or(toks.len());
            (lead + 2..stop, lead + 2)
        }
        _ => return (None, false),
    };
    let filter = at(rest, "WHERE");
    let whole = filter.is_none();
    let odd = [
        "FROM",
        "USING",
        "ORDER",
        "LIMIT",
        "RETURNING",
        "JOIN",
        "LOW_PRIORITY",
        "IGNORE",
        "QUICK",
        "OR",
    ];
    let target_odd = target.is_empty()
        || target.clone().any(|i| {
            toks[i].kind == Kind::Punct(b',')
                || (toks[i].depth == 0 && odd.contains(&words[i].as_str()))
        });
    // WHERE 里的 OR 是正常条件
    let rest_odd = (rest..toks.len())
        .any(|i| toks[i].depth == 0 && words[i] != "OR" && odd.contains(&words[i].as_str()));
    if target_odd || rest_odd {
        return (None, whole);
    }
    let table = &sql[toks[target.start].start..toks[target.end - 1].end];
    let cond = filter.map_or("", |i| &sql[toks[i].start..end]);
    (
        Some(
            format!("SELECT count(*) FROM {table} {cond}")
                .trim_end()
                .to_string(),
        ),
        whole,
    )
}

#[cfg(test)]
mod tests {
    use super::{Dialect::*, *};

    fn p(s: &str) -> Parsed {
        parse(s, Pg).unwrap()
    }

    #[test]
    fn single_statement_only() {
        assert_eq!(p(" select 1 ; ; -- done\n").sql, "select 1");
        for s in ["select 1; drop table t", "select ';' ; delete from t"] {
            assert_eq!(parse(s, Pg).unwrap_err(), "multiple");
        }
        for s in [
            "select ';'",
            "select \"a;b\"",
            "select $x$;$x$",
            "select E'\\';'",
            "/* ; /* ; */ */ select 1",
        ] {
            assert!(!p(s).write, "{s}");
        }
        assert_eq!(parse("  -- nothing", Pg).unwrap_err(), "empty");
        assert_eq!(parse("select 'x", Pg).unwrap_err(), "unterminated");
        assert_eq!(parse("select $a$ x", Pg).unwrap_err(), "unterminated");
    }

    #[test]
    fn mysql_comment_rules() {
        // 反斜杠转义只在 MySQL 里成立
        assert!(!parse(r"select '\';'", My).unwrap().write);
        assert_eq!(
            parse("select 5--3; delete from t", My).unwrap_err(),
            "multiple"
        );
        assert_eq!(
            parse("select 1 /*! ; delete from t */", My).unwrap_err(),
            "unsupported"
        );
        assert_eq!(
            parse("select 1 /*M! into outfile 'x' */", My).unwrap_err(),
            "unsupported"
        );
        assert_eq!(parse("select 1 # ; x\n", My).unwrap().sql, "select 1");
        assert!(!parse("select `a;b`", My).unwrap().write);
    }

    #[test]
    fn classifies_reads_and_writes() {
        for s in [
            "select * from t",
            "(select 1) union (select 2)",
            "with a as (select 1) select * from a",
            "values (1)",
            "show tables",
            "explain delete from t",
            "explain analyze select 1",
            "select \"delete\" from t",
            "select 'into' from t",
        ] {
            assert!(!p(s).write, "{s}");
        }
        for s in [
            "insert into t values (1)",
            "with a as (delete from t returning *) select * from a",
            "select * into x from t",
            "explain analyze delete from t",
            "create table t (id int)",
            "truncate t",
            "call f()",
            "whatever",
        ] {
            assert!(p(s).write, "{s}");
        }
        assert!(parse("select 1 into outfile '/tmp/x'", My).unwrap().write);
        assert!(p("drop table t").ddl && !p("delete from t").ddl);
        assert!(
            p("create database x").no_transaction && p("drop database if exists x").no_transaction
        );
        assert!(
            !p("create table database (id int)").no_transaction
                && !parse("create database x", My).unwrap().no_transaction
        );
        for s in [
            "begin",
            "commit",
            "set role x",
            "copy t to program 'x'",
            "attach 'x' as y",
            "123",
            "'a' select",
        ] {
            assert_eq!(parse(s, Pg).unwrap_err(), "unsupported", "{s}");
        }
    }

    #[test]
    fn detects_own_limit() {
        assert!(p("select 1 limit 5").limited);
        assert!(p("select 1 fetch first 5 rows only").limited);
        assert!(!p("select * from (select 1 limit 5) x").limited);
    }

    #[test]
    fn builds_count_for_simple_writes() {
        let c = |s: &str| p(s).count;
        assert_eq!(
            c("UPDATE orders o SET a = (select 1 where true), b = 2 WHERE o.x = 'a' OR y < 2;")
                .unwrap(),
            "SELECT count(*) FROM orders o WHERE o.x = 'a' OR y < 2"
        );
        assert_eq!(
            c("delete from \"s\".t where id in (select id from u)").unwrap(),
            "SELECT count(*) FROM \"s\".t where id in (select id from u)"
        );
        assert_eq!(c("delete from t").unwrap(), "SELECT count(*) FROM t");
        assert!(p("delete from t").whole_table && p("update t set a=1").whole_table);
        assert!(!p("delete from t where a=1").whole_table);
        for s in [
            "update t set a=1 from u where t.id=u.id",
            "delete from t using u where t.id=u.id",
            "update t set a=1 where b=2 limit 3",
            "update t, u set t.a=1 where b=2",
            "delete from t where a=1 returning *",
            "insert into t values (1)",
        ] {
            assert_eq!(c(s), None, "{s}");
        }
    }
}
