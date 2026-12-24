import { describe, expect, it } from "vitest";
import type { Engine, TableInfo } from "../hooks/useDatabases";
import { deleteSql, insertSql, isLocked, literal, pageSql, updateSql, type Column } from "./rowSql";

const col = (name: string, kind: string, extra: Partial<Column> = {}): Column =>
  ({ name, kind, nullable: true, default: null, primary: false, generated: false, references: null, comment: "", ...extra });
const table = (columns: Column[], full = "`s`.`t`"): TableInfo => ({ columns, indexes: [], ddl: "", select: "SELECT * FROM " + full });
const info = table([col("id", "bigint", { primary: true }), col("na`me", "varchar(20)")]);
const any = { column: "", op: "contains", value: "" } as const;

describe("rowSql", () => {
  it("MySQL 的数字裸写，免得大整数按浮点数比较；其他一律加引号", () => {
    const n = col("n", "bigint unsigned");
    expect(literal("mysql", n, "9007199254740993")).toBe("9007199254740993");
    expect(literal("mysql", n, "1 OR 1=1")).toBe("'1 OR 1=1'");
    expect(literal("postgres", n, "9007199254740993")).toBe("'9007199254740993'");
    expect(literal("mysql", col("s", "varchar(9)"), "007")).toBe("'007'");
    expect(literal("mysql", col("s", "text"), "a\\'b")).toBe("'a\\\\''b'");
    expect(literal("postgres", col("s", "text"), "a\\'b")).toBe("'a\\''b'");
    expect(literal("mysql", col("b", "binary(2)"), "0x00ff")).toBe("0x00ff");
    expect(literal("sqlite", col("b", "BLOB"), "0x00ff")).toBe("X'00ff'");
    expect(literal("sqlite", n, null)).toBe("NULL");
  });

  it("算出来的列和二进制列不给改", () => {
    for (const e of ["mysql", "sqlite", "postgres"] as Engine[]) {
      expect(isLocked(e, col("g", "int", { generated: true }))).toBe(true);
      expect(isLocked(e, col("b", "blob"))).toBe(e !== "postgres");
    }
  });

  it("翻页多取一行、按主键排序；筛选里的通配符当普通字符", () => {
    expect(pageSql("mysql", info, any, 2)).toBe("SELECT * FROM `s`.`t`\nORDER BY `id`\nLIMIT 101 OFFSET 200");
    expect(pageSql("mysql", info, { column: "na`me", op: "contains", value: "5%_!" }, 0)).toContain("WHERE CAST(`na``me` AS CHAR) LIKE '%5!%!_!!%' ESCAPE '!'");
    expect(pageSql("postgres", info, { ...any, value: "x" }, 0)).toMatch(/"id" AS text\) ILIKE '%x%'.* OR CAST\("na`me"/);
    expect(pageSql("mysql", info, { column: "id", op: "equals", value: "3" }, 0)).toContain("WHERE `id` = 3\n");
    expect(pageSql("mysql", info, { column: "id", op: "null", value: "" }, 0)).toContain("WHERE `id` IS NULL\n");
  });

  it("增删改只写动过的列，用原来的主键定位", () => {
    expect(insertSql("mysql", info, {})).toBe("INSERT INTO `s`.`t` () VALUES ()");
    expect(insertSql("sqlite", info, {})).toBe("INSERT INTO `s`.`t` DEFAULT VALUES");
    expect(insertSql("mysql", info, { "na`me": null })).toBe("INSERT INTO `s`.`t` (`na``me`)\nVALUES (NULL)");
    expect(updateSql("mysql", info, { id: "1", "na`me": "a" }, { id: "2" })).toBe("UPDATE `s`.`t`\nSET `id` = 2\nWHERE `id` = 1");
    const two = table([col("a", "int", { primary: true }), col("b", "text", { primary: true })], '"t"');
    expect(deleteSql("sqlite", two, [{ a: "1", b: null }])).toBe(`DELETE FROM "t"\nWHERE "a" = '1' AND "b" IS NULL`);
    expect(deleteSql("sqlite", two, [{ a: "1", b: "x" }, { a: "2", b: "y" }])).toBe(`DELETE FROM "t"\nWHERE ("a" = '1' AND "b" = 'x')\n   OR ("a" = '2' AND "b" = 'y')`);
  });
});
