import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export type Engine = "postgres" | "mysql" | "sqlite";
export type Tls = "auto" | "verify" | "encrypt" | "off";

// 没有密码字段：密码只在连接时输入，后端也没有地方存它
export interface DbConnection {
  id: string;
  name: string;
  engine: Engine;
  host: string;
  port: number; // 0 表示用默认端口
  user: string;
  database: string; // SQLite 时是文件路径
  sshSession: string; // 经由哪个 SSH 会话，空串为直连
  environment: string;
  tls: Tls;
  readOnly: boolean;
  autoLimit: boolean;
}

export interface SavedQuery {
  id: string;
  connectionId: string;
  name: string;
  sql: string;
}

export interface Grid {
  columns: { name: string; numeric: boolean }[];
  rows: (string | null)[][];
  truncated: boolean;
}

export type RunResult =
  | { type: "rows"; grid: Grid; limit: number; ms: number }
  | { type: "confirm"; verb: string; sql: string; count: number | null; wholeTable: boolean; reversible: boolean };

export interface DbObject {
  schema: string;
  name: string;
  view: boolean;
  rows: number | null;
  exact?: boolean; // 行数是翻看数据时数出来的，不是数据库的估算
}

// schemas 单独列出，空的库也要看得到
export interface Catalog {
  schemas: string[];
  objects: DbObject[];
}

export interface TableInfo {
  columns: {
    name: string;
    kind: string;
    nullable: boolean;
    default: string | null;
    primary: boolean;
    generated: boolean; // 由数据库算出来，不能写
    references: string | null;
    comment: string;
  }[];
  indexes: { name: string; columns: string; unique: boolean; method: string }[];
  ddl: string;
  select: string;
}

export interface DbInfo {
  version: string;
  schema: string;
  timeZone: string;
  writable: boolean;
}

export const ENGINES: { id: Engine; label: string; port: number }[] = [
  { id: "postgres", label: "PostgreSQL", port: 5432 },
  { id: "mysql", label: "MySQL", port: 3306 },
  { id: "sqlite", label: "SQLite", port: 0 },
];
export const engineOf = (id: Engine) => ENGINES.find((e) => e.id === id) ?? ENGINES[0];

export const emptyConnection = (): DbConnection => ({
  id: crypto.randomUUID(),
  name: "",
  engine: "postgres",
  host: "127.0.0.1",
  port: 0,
  user: "",
  database: "",
  sshSession: "",
  environment: "",
  tls: "auto",
  readOnly: true,
  autoLimit: true,
});

// 界面上怎么称呼一个连接。生产库写入时要照着输入，和 Rust 侧的 label 保持同一套规则
export const dbLabel = (c: DbConnection) =>
  c.name.trim() || (c.engine === "sqlite" ? (c.database.split(/[\\/]/).pop() ?? "") : c.host.trim());

export function useDatabases() {
  const [connections, setConnections] = useState<DbConnection[]>([]);
  const [queries, setQueries] = useState<SavedQuery[]>([]);
  // 配置文件损坏时必须停在错误上，当成空列表继续的话，一保存就把原来的连接全覆盖了
  const [error, setError] = useState("");

  const refresh = useCallback(
    () =>
      invoke<{ connections: DbConnection[]; queries: SavedQuery[] }>("db_load")
        .then((s) => {
          setConnections(Array.isArray(s?.connections) ? s.connections : []);
          setQueries(Array.isArray(s?.queries) ? s.queries : []);
          setError("");
        })
        .catch((e) => setError(String(e))),
    [],
  );
  useEffect(() => void refresh(), [refresh]);

  const saveQueries = useCallback(async (next: SavedQuery[]) => {
    await invoke("db_save_queries", { queries: next });
    setQueries(next);
  }, []);

  return { connections, queries, error, refresh, saveQueries };
}
