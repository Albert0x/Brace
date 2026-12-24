import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useLang } from "../i18n";
import {
  dbLabel,
  engineOf,
  type Catalog,
  type DbConnection,
  type DbInfo,
  type RunResult,
  type SavedQuery,
} from "../hooks/useDatabases";
import { askConfirm } from "./confirm";
import { DbCreateDatabase, DbCreateTable } from "./DbCreate";
import DbGrid from "./DbGrid";
import DbLogin from "./DbLogin";
import DbQueries from "./DbQueries";
import DbTable from "./DbTable";
import DbTree from "./DbTree";
import DbWrite, { type Pending } from "./DbWrite";
import Icon, { Kbd } from "./Icon";
import SqlEditor from "./SqlEditor";
import { destinationHost } from "./aiDraft";
import { emptyTable, type TableDraft } from "./tableDraft";
import { dbError, formatSql, statementAt, toCsv, toTsv } from "./dbSql";
import "./controls.css";
import "./db.css";

type Rows = Extract<RunResult, { type: "rows" }>;
type Outcome =
  | { kind: "rows"; result: Rows }
  | { kind: "done"; affected: number | null; ms: number }
  | { kind: "error"; text: string };

export default function DbWorkspace({
  active,
  tabId,
  connection,
  name,
  sidebar,
  queries,
  reopen,
  takeSecret,
  onSaveQueries,
  onInfo,
  onConnections,
  onAiSetup,
}: {
  active: boolean;
  tabId: string;
  connection: DbConnection | undefined; // 连接可能已经被删掉了
  name: string;
  sidebar: HTMLElement | null;
  queries: SavedQuery[];
  reopen: number; // 在连接页又点了一次「打开」就加一
  takeSecret: (tabId: string) => string | undefined; // 从连接页带过来的密码，取一次就没了
  onSaveQueries: (next: SavedQuery[]) => Promise<void>;
  onInfo: (tabId: string, info: DbInfo | null) => void;
  onConnections: () => void;
  onAiSetup: () => void;
}) {
  const { t } = useLang();
  const engine = connection?.engine ?? "postgres";
  const env = connection?.environment ?? "";
  const label = connection ? dbLabel(connection) : name;

  // 后端会话 id。每次连接换一个新的，旧会话迟到的结果不会串进来
  const [id, setId] = useState("");
  const [info, setInfo] = useState<DbInfo | null>(null);
  const [offline, setOffline] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [treeError, setTreeError] = useState("");
  const [table, setTable] = useState<{ schema: string; name: string; view: boolean } | null>(null);
  const [writable, setWritable] = useState(false);

  const [sql, setSql] = useState("");
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [showQueries, setShowQueries] = useState(false);
  const [notice, setNotice] = useState("");
  const editor = useRef<HTMLTextAreaElement>(null);
  const [creating, setCreating] = useState<"table" | "database" | "">("");
  const [draftTable, setDraftTable] = useState<TableDraft | null>(null);

  // 会话是按连上那一刻的设置建的。之后改了设置，这个标签仍连着旧的地方，必须说出来
  const [opened, setOpened] = useState("");
  const changed = !!opened && !!connection && opened !== JSON.stringify(connection);

  const [ai, setAi] = useState<[string, string] | null>(null);
  const [ask, setAsk] = useState("");
  const [asking, setAsking] = useState(false);
  const [aiNote, setAiNote] = useState("");

  // 关标签时把后端会话一起关掉，正在跑的语句也会被取消
  useEffect(() => {
    if (!id) return;
    return () => void invoke("db_close", { id }).catch(console.warn);
  }, [id]);
  useEffect(() => () => onInfo(tabId, null), [onInfo, tabId]);

  // 回到登录界面，写好的 SQL 和结果都留着
  const reconnect = () => {
    setId("");
    setOffline(false);
    setOpened("");
    setCatalog(null);
    setTable(null);
    setPending(null);
    setCreating("");
  };
  // 改完设置再点「打开」，意思就是按新设置连。正在跑语句时不打断，留给提示条上的按钮
  const [seen, setSeen] = useState(reopen);
  if (seen !== reopen) {
    setSeen(reopen);
    if ((changed || offline) && !running) reconnect();
  }

  // 所有后端调用都走这里：连接断了就切到重连界面
  const call = useCallback(
    async <T,>(command: string, args: Record<string, unknown>, session: string): Promise<T> => {
      try {
        return await invoke<T>(command, { id: session, ...args });
      } catch (e) {
        if (String(e) === "offline") setOffline(true);
        throw e;
      }
    },
    [],
  );
  const callHere = useCallback(<T,>(command: string, args: Record<string, unknown> = {}) => call<T>(command, args, id), [call, id]);

  const loadObjects = useCallback(
    (session: string) => {
      setTreeError("");
      return call<Catalog>("db_objects", {}, session)
        .then(setCatalog)
        .catch((e) => setTreeError(dbError(e, t)));
    },
    [call, t],
  );

  const connected = (session: string, next: DbInfo) => {
    setId(session);
    setOpened(JSON.stringify(connection));
    setInfo(next);
    setWritable(next.writable);
    setOffline(false);
    setPending(null);
    onInfo(tabId, next);
    void loadObjects(session);
    invoke<[string, string]>("ai_destination").then(setAi).catch(() => setAi(null));
  };

  const run = async () => {
    const el = editor.current;
    if (running || !el) return;
    const picked = sql.slice(el.selectionStart, el.selectionEnd).trim();
    const text = picked || statementAt(sql, engine, el.selectionStart);
    if (!text) return;
    setRunning(true);
    setNotice("");
    try {
      const r = await callHere<RunResult>("db_run", { sql: text });
      if (r.type === "rows") setOutcome({ kind: "rows", result: r });
      else setPending(r);
    } catch (e) {
      setOutcome({ kind: "error", text: dbError(e, t) });
    } finally {
      setRunning(false);
    }
  };

  const write = async (typed: string) => {
    if (!pending) return;
    const p = pending;
    setPending(null);
    setRunning(true);
    try {
      const r = await callHere<{ affected: number | null; ms: number }>("db_write", { sql: p.sql, expected: p.count, name: typed });
      setOutcome({ kind: "done", ...r });
      // 建表删表之后左边的列表就过时了
      if (r.affected === null) void loadObjects(id);
    } catch (e) {
      setOutcome({ kind: "error", text: dbError(e, t) });
    } finally {
      setRunning(false);
    }
  };

  // MySQL 连接没填数据库时，这台服务器上的库全都改得到
  const everything = engine === "mysql" && !!info && !info.schema;
  const toggleWritable = async () => {
    if (!writable && everything && !(await askConfirm({
      title: t("db.allWritableTitle"), body: t("db.allWritableBody"), action: t("db.allowWrite"), danger: true,
    }))) return;
    try {
      await callHere("db_set_writable", { writable: !writable });
      setWritable(!writable);
    } catch (e) {
      setOutcome({ kind: "error", text: dbError(e, t) });
    }
  };

  // 往编辑器里放一段新语句：不覆盖已经写的，光标停在新语句上，按运行就是跑它
  const insertSql = (text: string) => {
    const base = sql.trimEnd();
    const next = base ? base + (base.endsWith(";") ? "" : ";") + "\n\n" + text : text;
    setSql(next);
    setTable(null);
    setTimeout(() => {
      editor.current?.focus();
      editor.current?.setSelectionRange(next.length, next.length);
    });
  };

  const draft = async () => {
    if (!ai || asking || !ask.trim()) return;
    setAsking(true);
    setAiNote("");
    try {
      const d = await callHere<{ sql: string; explanation: string; partial: boolean }>("db_draft_sql", { url: ai[0], model: ai[1], prompt: ask });
      if (d.sql) insertSql(d.sql);
      setAiNote([d.explanation || (d.sql ? "" : t("ai.noCommand")), d.partial ? t("db.aiPartial") : ""].filter(Boolean).join(" "));
    } catch (e) {
      setAiNote(dbError(e, t));
    } finally {
      setAsking(false);
    }
  };

  const exportCsv = async (r: Rows) => {
    try {
      const path = await invoke<string | null>("db_save_csv", { name: "query.csv", text: toCsv(r.grid) });
      if (path) setNotice(t("db.exported", { path }));
    } catch (e) {
      setNotice(String(e));
    }
  };

  const ready = !!id && !offline;
  // 连着的时候又从连接页带来了密码，用不上就丢掉，不在内存里留着
  useEffect(() => {
    if (ready) takeSecret(tabId);
  }, [ready, reopen, takeSecret, tabId]);

  // 表单直接创建。SQL 和编辑器里的走同一套后端检查，只读时照样会被拦下
  const createNow = async (text: string): Promise<string> => {
    try {
      const r = await callHere<RunResult>("db_run", { sql: text });
      if (r.type !== "confirm") return "";
      if (env === "production") {
        setCreating("");
        setPending(r);
        return "";
      }
      const w = await callHere<{ affected: number | null; ms: number }>("db_write", { sql: r.sql, expected: r.count, name: "" });
      if (creating === "table") setDraftTable(null);
      setCreating("");
      setTable(null);
      setOutcome({ kind: "done", ...w });
      void loadObjects(id);
      return "";
    } catch (e) {
      return dbError(e, t);
    }
  };

  const schemas = catalog?.schemas ?? [];
  const countRows = useCallback(
    (schema: string, name: string, rows: number) =>
      setCatalog((c) => c && { ...c, objects: c.objects.map((o) => (o.schema === schema && o.name === name ? { ...o, rows, exact: true } : o)) }),
    [],
  );
  const newTable = () => {
    // 看着哪个库的表就默认建在哪个库里；没有当前库时让用户自己选
    setDraftTable((d) => (d && schemas.includes(d.schema) ? d : emptyTable(engine, table?.schema || info?.schema || schemas[0] || "")));
    setCreating("table");
  };
  const insertNew = (text: string) => {
    if (creating === "table") setDraftTable(null);
    setCreating("");
    insertSql(text);
  };
  const createProps = {
    writable, onAllowWrites: toggleWritable, onClose: () => setCreating(""), onInsert: insertNew, onCreate: createNow,
  };
  const title = outcome?.kind === "rows"
    ? t(outcome.result.grid.truncated ? "db.rowsMore" : "db.rows", { n: outcome.result.grid.rows.length, ms: outcome.result.ms })
    : outcome?.kind === "done"
      ? (outcome.affected === null ? t("db.done", { ms: outcome.ms }) : t("db.affected", { n: outcome.affected, ms: outcome.ms }))
      : "";

  return (
    <div className="db-ws ctl" style={{ display: active ? "flex" : "none" }}>
      {active && sidebar && createPortal(
        <DbTree
          name={label}
          version={info?.version ?? engineOf(engine).label}
          env={env}
          catalog={ready ? catalog : null}
          error={treeError}
          home={info?.schema ?? ""}
          selected={table}
          connected={ready}
          onSelect={(o) => setTable({ schema: o.schema, name: o.name, view: o.view })}
          onRefresh={() => loadObjects(id)}
          onConnections={onConnections}
          onNewTable={newTable}
          onNewDatabase={engine === "sqlite" ? undefined : () => setCreating("database")}
        />,
        sidebar,
      )}

      {changed && ready && (
        <div className="db-changed" role="status">
          <Icon name="alert" size={15} />
          <span>{t("db.changed")}</span>
          <button disabled={running} onClick={reconnect}>{t("db.reconnect")}</button>
        </div>
      )}

      {table && ready && (
        <DbTable
          key={id + table.schema + "." + table.name}
          engine={engine}
          schema={table.schema}
          name={table.name}
          view={table.view}
          label={label}
          production={env === "production"}
          writable={writable}
          onToggleWritable={toggleWritable}
          onCount={countRows}
          call={callHere}
          onQuery={insertSql}
          onClose={() => setTable(null)}
        />
      )}

      {/* 看表时查询页只隐藏：写了一半的 SQL、撤销记录和结果都要留着 */}
      <div className="db-query" hidden={!!table && ready}>
        <div className="ws-bar">
          {running ? (
            <button onClick={() => callHere("db_cancel").catch(console.warn)}>{t("db.stop")}</button>
          ) : (
            <button className="rf-primary" disabled={!ready || !sql.trim()} onClick={run}>
              {t("db.run")} <Kbd keys="Ctrl+Enter" />
            </button>
          )}
          <button disabled={!sql.trim()} onClick={() => setSql(formatSql(sql, engine))}>{t("db.format")}</button>
          <button onClick={() => setShowQueries(true)}><Icon name="star" size={13} /> {t("db.queries")}</button>
          <span className="ws-gap" />
          <span className={"db-mode" + (writable ? " on" : "")}>{writable ? t("db.writable") : t("db.readOnlyChip")}</span>
          {writable && everything && <span className="db-hint warn" title={t("db.allWritableBody")}>{t("db.allWritable")}</span>}
          {!writable && env === "production" && <span className="db-hint">{t("db.prodReadOnly")}</span>}
          <button className={"toggle" + (writable ? " on" : "")} aria-pressed={writable} aria-label={t("db.allowWrite")} title={t("db.allowWrite")} disabled={!ready || running} onClick={toggleWritable}>
            <span className="toggle-knob" />
          </button>
        </div>
        <div className="db-ai">
          <Icon name="sparkles" size={15} />
          {ai ? (
            <>
              <input
                value={ask}
                maxLength={2000}
                aria-label={t("db.aiLabel")}
                placeholder={t("db.aiPlaceholder")}
                onChange={(e) => setAsk(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && void draft()}
              />
              <span className="db-hint" title={ai[0]}>{t("db.aiScope", { model: ai[1], host: destinationHost(ai[0]) })}</span>
              <button disabled={!ready || asking || !ask.trim()} onClick={draft}>{asking ? t("ai.asking") : t("db.aiDraft")}</button>
            </>
          ) : (
            <>
              <span className="db-hint grow">{t("db.aiSetup")}</span>
              <button onClick={onAiSetup}>{t("ai.openProfiles")}</button>
            </>
          )}
        </div>
        {aiNote && <p className="db-ai-note" role="status">{aiNote}</p>}
        <SqlEditor value={sql} engine={engine} label={t("db.editor")} placeholder={t("db.editorHint")} inputRef={editor} onChange={setSql} onRun={run} />
        <div className="db-result-bar">
          <strong>{t("db.result")}</strong>
          <span role="status">{running ? t("db.running") : title}</span>
          <span className="ws-gap" />
          {notice && <span className="db-hint db-path" role="status" title={notice}>{notice}</span>}
          {outcome?.kind === "rows" && (
            <>
              <button
                className="ghost"
                onClick={() =>
                  navigator.clipboard.writeText(toTsv(outcome.result.grid)).then(() => setNotice(t("db.copied")), (e) => setNotice(String(e)))}
              >
                <Icon name="copy" size={13} /> {t("db.copy")}
              </button>
              <button className="ghost" onClick={() => exportCsv(outcome.result)}><Icon name="download" size={13} /> {t("db.export")}</button>
            </>
          )}
        </div>
        {outcome?.kind === "rows" ? (
          <DbGrid key={outcome.result.ms + ":" + outcome.result.grid.rows.length} grid={outcome.result.grid} label={t("db.result")} />
        ) : outcome?.kind === "error" ? (
          <pre className="db-error" role="alert">{outcome.text}</pre>
        ) : (
          <div className="db-blank">{outcome ? title : t("db.blank")}</div>
        )}
      </div>

      {!ready && (
        <DbLogin
          key={reopen}
          active={active}
          connection={connection}
          label={label}
          offline={offline}
          secret={() => takeSecret(tabId)}
          onConnected={connected}
          onEdit={onConnections}
        />
      )}
      {pending && ready && (
        <DbWrite pending={pending} label={label} production={env === "production"} onCancel={() => setPending(null)} onConfirm={write} />
      )}
      {creating === "table" && ready && draftTable && (
        <DbCreateTable engine={engine} schemas={schemas} draft={draftTable} onDraft={setDraftTable} {...createProps} />
      )}
      {creating === "database" && ready && (
        <DbCreateDatabase engine={engine} scoped={!everything} {...createProps} />
      )}
      {showQueries && connection && (
        <DbQueries
          sql={sql}
          connectionId={connection.id}
          queries={queries}
          onSave={onSaveQueries}
          onLoad={(text) => {
            setShowQueries(false);
            insertSql(text);
          }}
          onClose={() => setShowQueries(false)}
        />
      )}
    </div>
  );
}
