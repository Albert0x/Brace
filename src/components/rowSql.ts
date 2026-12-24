import type { Engine, TableInfo } from "../hooks/useDatabases";
import { quoteName, quoteText } from "./tableDraft";

// 数据页的查询和增删改 → SQL。只拼语句，能不能写、影响几行都由后端核对
export type Column = TableInfo["columns"][number];
export type Row = Record<string, string | null>;
export type FilterOp = "contains" | "equals" | "null";
export interface Filter {
  column: string; // 空串表示任意列
  op: FilterOp;
  value: string;
}

export const PAGE = 100;

const NUMERIC = /int|serial|decimal|numeric|float|double|real|year|money/i;
const TEXT = /char|text|clob|enum|set\b/i;
export const isText = (c: Column) => TEXT.test(c.kind) || !c.kind;
const isBinary = (c: Column) => /blob|binary|bytea|^bit/i.test(c.kind);
// 自动算出来的列写不了；二进制在界面上是十六进制，改了容易存错（PostgreSQL 的 \x 写法能原样存回去）
export const isLocked = (engine: Engine, c: Column) => c.generated || (engine !== "postgres" && isBinary(c));

export function literal(engine: Engine, c: Column, v: string | null): string {
  if (v === null) return "NULL";
  // MySQL 拿文字和整数列比较时会先都转成浮点数，大整数会认错行，所以数字必须裸写
  if (engine === "mysql" && NUMERIC.test(c.kind) && /^(?:-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false)$/i.test(v)) return v;
  if (engine !== "postgres" && isBinary(c) && /^0x(?:[0-9a-f]{2})+$/i.test(v)) return engine === "mysql" ? v : `X'${v.slice(2)}'`;
  return quoteText(engine, v);
}

const keys = (info: TableInfo) => info.columns.filter((c) => c.primary);
export const hasKey = (info: TableInfo) => keys(info).length > 0;

const matchKey = (engine: Engine, info: TableInfo, row: Row) =>
  keys(info).map((c) => quoteName(engine, c.name) + (row[c.name] === null ? " IS NULL" : " = " + literal(engine, c, row[c.name]))).join(" AND ");

function condition(engine: Engine, info: TableInfo, f: Filter): string {
  const columns = f.column ? info.columns.filter((c) => c.name === f.column) : info.columns;
  if (f.op === "null") return columns.map((c) => quoteName(engine, c.name) + " IS NULL").join(" OR ");
  if (!f.value) return "";
  // 任意列只做包含：拿一段文字去和日期、整数列比相等，PostgreSQL 会直接报错
  if (f.op === "equals" && f.column) return columns.map((c) => quoteName(engine, c.name) + " = " + literal(engine, c, f.value)).join(" OR ");
  const pattern = quoteText(engine, "%" + f.value.replace(/[!%_]/g, "!$&") + "%");
  const [type, like] = engine === "postgres" ? ["text", "ILIKE"] : engine === "mysql" ? ["CHAR", "LIKE"] : ["TEXT", "LIKE"];
  return columns.map((c) => `CAST(${quoteName(engine, c.name)} AS ${type}) ${like} ${pattern} ESCAPE '!'`).join(" OR ");
}

// 多取一行用来判断有没有下一页。按主键排序，改完一行它不会跑到别的位置
export function pageSql(engine: Engine, info: TableInfo, filter: Filter, page: number): string {
  const where = condition(engine, info, filter);
  const order = keys(info).map((c) => quoteName(engine, c.name)).join(", ");
  return [info.select, where && `WHERE ${where}`, order && `ORDER BY ${order}`, `LIMIT ${PAGE + 1} OFFSET ${page * PAGE}`].filter(Boolean).join("\n");
}

const target = (info: TableInfo) => info.select.replace(/^SELECT \* FROM /, "");
const pairs = (engine: Engine, info: TableInfo, values: Row) =>
  info.columns.filter((c) => c.name in values).map((c) => [quoteName(engine, c.name), literal(engine, c, values[c.name])]);

export function insertSql(engine: Engine, info: TableInfo, values: Row): string {
  const list = pairs(engine, info, values);
  if (!list.length) return `INSERT INTO ${target(info)} ${engine === "mysql" ? "() VALUES ()" : "DEFAULT VALUES"}`;
  return `INSERT INTO ${target(info)} (${list.map((p) => p[0]).join(", ")})\nVALUES (${list.map((p) => p[1]).join(", ")})`;
}

export const updateSql = (engine: Engine, info: TableInfo, row: Row, values: Row) =>
  `UPDATE ${target(info)}\nSET ${pairs(engine, info, values).map((p) => p.join(" = ")).join(", ")}\nWHERE ${matchKey(engine, info, row)}`;

export const deleteSql = (engine: Engine, info: TableInfo, rows: Row[]) =>
  `DELETE FROM ${target(info)}\nWHERE ${rows.map((r) => (rows.length > 1 ? `(${matchKey(engine, info, r)})` : matchKey(engine, info, r))).join("\n   OR ")}`;
