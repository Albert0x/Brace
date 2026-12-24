import { describe, expect, it } from "vitest";
import { databaseSql, emptyColumn, emptyTable, tableProblem, tableSql, type TableDraft } from "./tableDraft";
import type { Engine } from "../hooks/useDatabases";

const draft = (engine: Engine, fields: Partial<TableDraft> = {}): TableDraft => ({ ...emptyTable(engine, "shop"), name: "orders", ...fields });
const fallback = (engine: Engine, type: string, value: string) =>
  tableSql(engine, draft(engine, { columns: [{ ...emptyColumn(engine), name: "a", type, fallback: value }] })).split("DEFAULT ")[1]?.split("\n")[0];

describe("tableDraft", () => {
  it("默认表单只差表名，末尾的空行不算一列", () => {
    expect(tableProblem(emptyTable("mysql", "shop"))).toBe("db.create.needName");
    expect(tableSql("mysql", draft("mysql"))).toBe("CREATE TABLE `shop`.`orders` (\n  `id` BIGINT AUTO_INCREMENT NOT NULL,\n  PRIMARY KEY (`id`)\n);");
    expect(tableSql("sqlite", draft("sqlite"))).toBe('CREATE TABLE "orders" (\n  "id" INTEGER NOT NULL,\n  PRIMARY KEY ("id")\n);');
  });

  it("名字里的引号要转义", () => {
    expect(databaseSql("mysql", " a`b ")).toBe("CREATE DATABASE `a``b` CHARACTER SET utf8mb4;");
    expect(databaseSql("postgres", 'a"b')).toBe('CREATE DATABASE "a""b";');
  });

  it("默认值：数字、关键字、函数照写，其余当文字", () => {
    expect(fallback("postgres", "INTEGER", "-1.5")).toBe("-1.5");
    expect(fallback("mysql", "VARCHAR(20)", "007")).toBe("'007'");
    expect(fallback("mysql", "TEXT", "it's \\ ok")).toBe("'it''s \\\\ ok'");
    expect(fallback("sqlite", "TEXT", "'x''y'")).toBe("'x''y'");
    expect(fallback("mysql", "DATETIME", "current_timestamp")).toBe("CURRENT_TIMESTAMP");
    expect(fallback("mysql", "DATETIME", "now()")).toBe("now()");
    expect(fallback("mysql", "CHAR(36)", "uuid()")).toBe("(uuid())");
    expect(fallback("sqlite", "TEXT", "datetime('now')")).toBe("(datetime('now'))");
    expect(fallback("postgres", "TIMESTAMPTZ", "now()")).toBe("now()");
  });

  it("列没填完或重名时不给生成", () => {
    const col = { ...emptyColumn("postgres"), name: "a" };
    expect(tableProblem(draft("postgres", { columns: [col, { ...col, name: "A " }] }))).toBe("db.create.duplicate");
    expect(tableProblem(draft("postgres", { columns: [{ ...col, type: " " }] }))).toBe("db.create.incomplete");
    expect(tableProblem(draft("postgres", { columns: [{ ...col, name: "", fallback: "1" }] }))).toBe("db.create.incomplete");
    expect(tableProblem(draft("postgres", { columns: [emptyColumn("postgres")] }))).toBe("db.create.needColumn");
  });
});
