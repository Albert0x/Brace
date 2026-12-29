import { describe, expect, it } from "vitest";
import { createT } from "../i18n";
import { dbError, formatSql, statementAt, toCsv, toTsv, tokenize } from "./dbSql";

const kinds = (sql: string, engine: "postgres" | "mysql" | "sqlite" = "postgres") =>
  tokenize(sql, engine).filter((t) => t.kind !== "space").map((t) => [t.kind, t.text]);

describe("tokenize", () => {
  it("原文一个字符都不丢，没闭合的引号也不会卡死", () => {
    for (const sql of ["SELECT 'a''b', \"x\" -- 说明\nFROM 表 WHERE a>=1.5;", "select 'open", "/* x", "$a$ ; $a$ $1 🙂", "`x", "[y"]) {
      for (const e of ["postgres", "mysql", "sqlite"] as const) {
        expect(tokenize(sql, e).map((t) => t.text).join("")).toBe(sql);
      }
    }
  });

  it("按数据库区分注释、引号和转义", () => {
    expect(kinds("5--3", "mysql").map((k) => k[1])).toEqual(["5", "-", "-", "3"]);
    expect(kinds("5--3")).toEqual([["number", "5"], ["comment", "--3"]]);
    expect(kinds("'\\';'", "mysql")).toEqual([["string", "'\\';'"]]);
    expect(kinds("$x$;$x$")).toEqual([["string", "$x$;$x$"]]);
    // 点后面的是列名，不是关键字
    expect(kinds("t.end")[2]).toEqual(["word", "end"]);
  });
});

describe("statementAt", () => {
  const sql = "select 1;\n\n-- 第二条\nselect ';' ;\n";
  it("取光标所在的那条", () => {
    expect(statementAt(sql, "postgres", 3)).toBe("select 1;");
    expect(statementAt(sql, "postgres", 10)).toBe("select 1;");
    expect(statementAt(sql, "postgres", sql.indexOf("';'"))).toBe("select ';' ;");
    expect(statementAt(sql, "postgres", sql.length)).toBe("select ';' ;");
    expect(statementAt("  \n select 2", "postgres", 0)).toBe("select 2");
    expect(statementAt(" -- 空", "postgres", 0)).toBe("");
  });
});

describe("formatSql", () => {
  it("分行、大写关键字，字符串和注释原样保留", () => {
    expect(formatSql("select a,b from t left join u on t.id=u.id where a between 1 and 2 and b='x  and y' order by a desc limit 5", "postgres")).toBe(
      "SELECT a, b\nFROM t\nLEFT JOIN u ON t.id=u.id\nWHERE a BETWEEN 1 AND 2\n  AND b='x  and y'\nORDER BY a DESC\nLIMIT 5",
    );
    expect(formatSql("select 1 -- 说明\n, (select max(x) from t where a and b)", "postgres")).toBe(
      "SELECT 1 -- 说明\n, (SELECT max(x) FROM t WHERE a AND b)",
    );
    expect(formatSql("delete from t; update t set a=1", "postgres")).toBe("DELETE FROM t;\n\nUPDATE t\nSET a=1");
  });
  it("再排一次结果不变，除空白和大小写外内容不变", () => {
    const sql = "with a as (select 1) insert into t (x) values ('A''b') returning x -- end";
    const once = formatSql(sql, "postgres");
    expect(formatSql(once, "postgres")).toBe(once);
    const bare = (s: string) => s.replace(/\s/g, "").toLowerCase();
    expect(bare(once)).toBe(bare(sql));
  });
});

it("导出 CSV 会转义，NULL 是空；复制成表格时不让换行撑乱行列", () => {
  const grid = { columns: [{ name: "a", numeric: true }, { name: "b,c", numeric: false }], rows: [["1", 'x"y\nz'], [null, ""]], truncated: false };
  expect(toCsv(grid)).toBe('a,"b,c"\r\n1,"x""y\nz"\r\n,\r\n');
  expect(toTsv(grid)).toBe('a\tb,c\n1\tx"y z\n\t');
});

it("错误代号换成人话，数据库自己的报错原样给出", () => {
  const t = createT("zh");
  expect(dbError("mismatch:214:215", t)).toContain("预计 214 行，实际会影响 215 行");
  expect(dbError("notRolledBack:Duplicate entry: abc", t)).toContain("Duplicate entry: abc");
  expect(dbError("network: refused", t)).toMatch(/连不上数据库[\s\S]*refused/);
  expect(dbError('column "x" does not exist', t)).toBe('column "x" does not exist');
});

it.each(["zh", "en"] as const)("%s 行数不符时区分已回滚和无法回滚", (lang) => {
  const t = createT(lang);
  const warning = dbError("notRolledBack:mismatch:1:2", t);
  expect(warning).toMatch(lang === "zh" ? /无法回滚.*核对数据/ : /could not be rolled back.*check the data/i);
  expect(warning).toMatch(/1.*2/);
  expect(warning).not.toMatch(/已回滚|重新执行|nothing was committed|run it again|rolled back successfully/i);
  expect(dbError("mismatch:1:2", t)).toMatch(lang === "zh" ? /已回滚/ : /nothing was committed/);
});
