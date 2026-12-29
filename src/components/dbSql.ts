import type { Engine, Grid } from "../hooks/useDatabases";

// 编辑器用的 SQL 词法：高亮、取光标所在的语句、排版。
// 能不能写、是不是一条语句由后端判断，这里看错了只影响显示
export type TokenKind = "space" | "comment" | "string" | "number" | "keyword" | "word" | "punct";
export interface Token {
  kind: TokenKind;
  text: string;
  start: number;
}

const KEYWORDS = new Set(
  ("SELECT FROM WHERE AND OR NOT NULL IS IN LIKE ILIKE BETWEEN JOIN LEFT RIGHT INNER OUTER FULL CROSS ON AS USING GROUP ORDER BY HAVING " +
    "LIMIT OFFSET UNION INTERSECT EXCEPT ALL DISTINCT INSERT INTO VALUES UPDATE SET DELETE CASE WHEN THEN ELSE END CREATE TABLE VIEW " +
    "INDEX DROP ALTER ADD COLUMN PRIMARY FOREIGN KEY REFERENCES DEFAULT UNIQUE CONSTRAINT WITH RECURSIVE RETURNING ASC DESC EXISTS " +
    "TRUE FALSE EXPLAIN ANALYZE SHOW DESCRIBE PRAGMA TRUNCATE CAST OVER PARTITION").split(" "),
);

export function tokenize(sql: string, engine: Engine): Token[] {
  const my = engine === "mysql";
  const pg = engine === "postgres";
  const rules: [TokenKind, RegExp][] = [
    ["space", /\s+/y],
    // MySQL 的 -- 后面要跟空白才是注释
    ["comment", my ? /--(?=\s|$)[^\n]*|#[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y : /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y],
    ["string", my ? /'(?:[^'\\]|\\[\s\S]|'')*(?:'|$)|"(?:[^"\\]|\\[\s\S]|"")*(?:"|$)/y : /'(?:[^']|'')*(?:'|$)/y],
    ["word", my ? /`(?:[^`]|``)*(?:`|$)/y : pg ? /"(?:[^"]|"")*(?:"|$)/y : /"(?:[^"]|"")*(?:"|$)|`(?:[^`]|``)*(?:`|$)|\[[^\]]*(?:\]|$)/y],
    ["number", /\d[\w.]*/y],
    ["word", /[\p{L}_][\p{L}\p{N}_$]*/uy],
    ["punct", /[\s\S]/y],
  ];
  if (pg) rules.splice(2, 0, ["string", /\$([\p{L}_][\p{L}\p{N}_]*)?\$[\s\S]*?(?:\$\1\$|$)|[eE]'(?:[^'\\]|\\[\s\S]|'')*(?:'|$)/uy]);

  const out: Token[] = [];
  let at = 0;
  while (at < sql.length) {
    for (const [kind, re] of rules) {
      re.lastIndex = at;
      const text = re.exec(sql)?.[0];
      if (!text) continue;
      const prev = out[out.length - 1];
      // t.end 这种点后面的是列名，不是关键字
      const keyword = kind === "word" && KEYWORDS.has(text.toUpperCase()) && prev?.text !== ".";
      out.push({ kind: keyword ? "keyword" : kind, text, start: at });
      at += text.length;
      break;
    }
  }
  return out;
}

// 光标所在的那条语句。光标停在分号后面、下一条还没开始时，算前一条
export function statementAt(sql: string, engine: Engine, caret: number): string {
  const parts: { start: number; end: number; solid: boolean }[] = [];
  let cur = { start: 0, end: 0, solid: false };
  for (const t of tokenize(sql, engine)) {
    cur.end = t.start + t.text.length;
    if (t.kind === "punct" && t.text === ";") {
      parts.push(cur);
      cur = { start: cur.end, end: cur.end, solid: false };
    } else if (t.kind !== "space" && t.kind !== "comment") {
      // 语句从第一个有效字符算起，前面的空行归上一条
      if (!cur.solid) cur.start = t.start;
      cur.solid = true;
    }
  }
  parts.push(cur);
  const solid = parts.filter((p) => p.solid);
  const hit = solid.filter((p) => p.start <= caret).pop() ?? solid[0];
  return hit ? sql.slice(hit.start, hit.end).trim() : "";
}

const BREAK = new Set(["SELECT", "FROM", "WHERE", "GROUP", "ORDER", "HAVING", "LIMIT", "UNION", "INTERSECT", "EXCEPT", "SET", "VALUES", "RETURNING"]);
const SIDES = new Set(["LEFT", "RIGHT", "INNER", "FULL", "CROSS"]);

// 只动空白和关键字大小写，不增删别的字符：排版不该改变语句的意思。
// 括号里的内容保持一行，子查询拆开反而不好读
export function formatSql(sql: string, engine: Engine): string {
  const toks = tokenize(sql, engine);
  const code = toks.filter((t) => t.kind !== "space");
  let out = "";
  let depth = 0;
  let between = false;
  code.forEach((t, i) => {
    const prev = code[i - 1];
    const upper = t.kind === "keyword" ? t.text.toUpperCase() : "";
    const before = prev?.kind === "keyword" ? prev.text.toUpperCase() : "";
    const next = code[i + 1]?.text.toUpperCase();
    let gap = prev && prev.start + prev.text.length < t.start ? " " : "";
    if (prev?.text === ",") gap = " ";
    if (prev?.text === ";" ) gap = "\n\n";
    else if (prev?.kind === "comment" && !prev.text.startsWith("/*")) gap = "\n";
    else if (prev && depth === 0 && upper) {
      const join = (SIDES.has(upper) && (next === "JOIN" || next === "OUTER")) || (upper === "JOIN" && !SIDES.has(before) && before !== "OUTER");
      if ((BREAK.has(upper) && !(before === "DISTINCT" || before === "DELETE")) || join) gap = "\n";
      else if (upper === "OR" || (upper === "AND" && !between)) gap = "\n  ";
      if (upper === "BETWEEN") between = true;
      else if (upper === "AND") between = false;
    }
    if (t.text === ")" && t.kind === "punct") depth = Math.max(0, depth - 1);
    if (t.text === "(" && t.kind === "punct") depth++;
    out += gap + (upper || t.text);
  });
  return out;
}

const csvCell = (v: string | null) => (v === null ? "" : /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export const toCsv = (g: Grid) =>
  [g.columns.map((c) => c.name), ...g.rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

// 贴进表格软件用。单元格里的制表符和换行会把行列撑乱，换成空格
export const toTsv = (g: Grid) =>
  [g.columns.map((c) => c.name), ...g.rows]
    .map((r) => r.map((v) => (v ?? "").replace(/[\t\r\n]+/g, " ")).join("\t"))
    .join("\n");

const CODES = [
  "readOnly", "multiple", "unsupported", "unterminated", "empty", "offline", "timeout", "cancelled", "sshNeeded",
  "nameMismatch", "count", "commitUnknown", "removed", "incomplete", "params", "noTable", "network", "tunnel",
  "changedKey", "auth", "key", "missingUser", "edited", "fileExists",
];

// 后端的错误代号 → 人话；数据库自己报的错原样给出，那才是用户查得到资料的文字
export function dbError(e: unknown, t: (key: string, p?: Record<string, string | number>) => string): string {
  const text = String(e);
  const [code, ...rest] = text.split(":");
  if (code === "mismatch") return t("db.err.mismatch", { expected: rest[0], actual: rest[1] });
  if (code === "notRolledBack") {
    // 普通 mismatch 包含回滚成功和重试提示，这里只能补充行数。
    const detail = rest[0] === "mismatch"
      ? t("db.err.affectedCounts", { expected: rest[1], actual: rest[2] })
      : dbError(rest.join(":"), t);
    return t("db.err.notRolledBack") + "\n" + detail;
  }
  // 各家没带密码时的说法：MySQL、PostgreSQL 驱动、PostgreSQL 服务器
  if (/using password: NO|password missing|no password supplied/i.test(text)) return t("db.err.needPassword") + "\n" + text;
  if (!CODES.includes(code)) return text;
  const detail = rest.join(":").trim();
  return t("db.err." + code) + (detail ? "\n" + detail : "");
}
