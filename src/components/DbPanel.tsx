import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useLang } from "../i18n";
import {
  dbLabel,
  emptyConnection,
  engineOf,
  ENGINES,
  type DbConnection,
  type DbInfo,
  type Tls,
} from "../hooks/useDatabases";
import { sshLabel, type SshSession } from "../hooks/useSshSessions";
import EnvChip from "./EnvChip";
import Icon, { BraceMark } from "./Icon";
import { dbError } from "./dbSql";
import "./controls.css";
import "./remote.css";
import "./db.css";

const ENVS = [
  ["test", "ssh.envTest"],
  ["staging", "ssh.envStaging"],
  ["production", "ssh.envProduction"],
] as const;
const TLS: Tls[] = ["auto", "verify", "encrypt", "off"];

// 数据库连接页：侧栏列出连接，点开的那个在主区编辑。
// 密码只在这一页的内存里，用来测试连接或带进刚打开的标签，不进配置文件
export default function DbPanel({
  visible,
  main,
  connections: incoming,
  loadError,
  sshSessions,
  onChanged,
  onOpen,
  onBack,
}: {
  visible: boolean;
  main: HTMLElement | null;
  connections: DbConnection[];
  loadError: string;
  sshSessions: SshSession[];
  onChanged: () => void | Promise<void>;
  onOpen: (c: DbConnection, password: string) => void;
  onBack?: () => void; // 当前就是数据库标签时，回到它的表列表
}) {
  const { t } = useLang();
  const [connections, setConnections] = useState(incoming);
  const [query, setQuery] = useState("");
  const [openId, setOpenId] = useState("");
  const [password, setPassword] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [confirmId, setConfirmId] = useState("");
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);

  // 同步外面的最新数据，但正在编辑的内容不能被冲掉
  useEffect(() => {
    if (!dirty) setConnections(incoming);
  }, [incoming, dirty]);

  const current = connections.find((c) => c.id === openId);
  const q = query.trim().toLowerCase();
  const shown = connections.filter((c) =>
    [dbLabel(c), c.host, c.database, engineOf(c.engine).label].join(" ").toLowerCase().includes(q));

  const open = (id: string) => {
    if (id !== openId) setPassword("");
    setOpenId(id);
    setConfirmId("");
    setTest(null);
    setError("");
  };
  const patch = (fields: Partial<DbConnection>) => {
    setConnections((list) => list.map((c) => (c.id === openId ? { ...c, ...fields } : c)));
    setDirty(true);
    setSaved(false);
    setTest(null);
    setError("");
  };
  const add = () => {
    const c = emptyConnection();
    setQuery("");
    setConnections((list) => [...list, c]);
    open(c.id);
    setDirty(true);
    setSaved(false);
  };
  const remove = (id: string) => {
    setConnections((list) => list.filter((c) => c.id !== id));
    open("");
    setDirty(true);
    setSaved(false);
  };
  const discard = () => {
    setConnections(incoming);
    setDirty(false);
    setError("");
  };
  const connect = (c: DbConnection) => {
    onOpen(c, c.id === openId ? password : "");
    open("");
    setPassword("");
  };

  const save = async () => {
    if (!dirty || busy) return;
    const blank = connections.find((c) => !(c.engine === "sqlite" ? c.database : c.host).trim());
    if (blank) {
      open(blank.id);
      setError(t("db.err.incomplete"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await invoke("db_save_connections", { connections });
      // 等外面读回新列表再退出编辑状态，否则会闪一下保存前的旧数据
      await onChanged();
      setDirty(false);
      setSaved(true);
    } catch (e) {
      setError(dbError(e, t));
    } finally {
      setBusy(false);
    }
  };

  const tryConnect = async () => {
    if (!current || busy) return;
    setBusy(true);
    setTest(null);
    try {
      const info = await invoke<DbInfo>("db_test", { connection: current, password });
      setTest({ ok: true, text: t("db.testOk", { version: info.version }) });
    } catch (e) {
      setTest({ ok: false, text: dbError(e, t) });
    } finally {
      setBusy(false);
    }
  };

  const where = (c: DbConnection) => {
    const via = c.engine === "sqlite" ? t("db.localFile") : c.sshSession ? t("db.viaSsh") : c.host;
    return engineOf(c.engine).label + " · " + via;
  };

  const saveButton = (
    <button className="rf-primary" disabled={!dirty || busy} onClick={save}>{t("ssh.save")}</button>
  );

  const field = (key: "name" | "host" | "user" | "database", label: string, cls: string, placeholder = "") => (
    <label className={cls}>
      <span>{label}</span>
      <input
        className={key === "name" ? "" : "mono"}
        value={current?.[key] ?? ""}
        spellCheck={false}
        placeholder={placeholder}
        onChange={(e) => patch({ [key]: e.target.value })}
      />
    </label>
  );
  const option = (title: string, desc: string, on: boolean, change: (v: boolean) => void, disabled = false) => (
    <div className="set-row">
      <div className="set-row-text">
        <div className="set-row-title">{title}</div>
        <div className="set-row-desc">{desc}</div>
      </div>
      <button className={"toggle" + (on ? " on" : "")} aria-pressed={on} aria-label={title} disabled={disabled} onClick={() => change(!on)}>
        <span className="toggle-knob" />
      </button>
    </div>
  );

  return (
    <section className="side-page ssh-page" hidden={!visible}>
      <div className="sidebar-head">
        <span>{t("db.list")}</span>
        {onBack && (
          <button className="sidebar-actions" title={t("db.back")} aria-label={t("db.back")} onClick={onBack}>
            <Icon name="table" size={14} />
          </button>
        )}
        <button className="sidebar-actions" disabled={busy || !!loadError} title={t("db.new")} aria-label={t("db.new")} onClick={add}>
          <Icon name="plus" size={15} />
        </button>
      </div>
      {connections.length > 0 && (
        <div className="hist-bar">
          <label className="search-box">
            <Icon name="search" size={14} />
            <input value={query} placeholder={t("db.search")} aria-label={t("db.search")} onChange={(e) => setQuery(e.target.value)} />
          </label>
        </div>
      )}
      <div className="hist-list">
        {loadError ? (
          <div className="git-empty" role="alert">{t("db.loadError")}<br />{loadError}</div>
        ) : connections.length === 0 ? (
          <div className="git-empty">
            <p>{t("db.sub")}</p>
            <button onClick={add}>{t("db.new")}</button>
          </div>
        ) : shown.length === 0 ? (
          <div className="git-empty">{t("db.noMatch")}</div>
        ) : (
          shown.map((c) => {
            const on = c.id === openId;
            return (
              <button
                key={c.id}
                className={"host-row" + (on ? " selected" : "")}
                aria-pressed={on}
                title={t("db.doubleClick")}
                onClick={() => open(c.id)}
                onDoubleClick={() => !dirty && !busy && connect(c)}
              >
                <BraceMark side="left" />
                <Icon name="database" size={15} className="host-icon" />
                <span className="host-text">
                  <span>{dbLabel(c) || t("ssh.untitled")}</span>
                  <span className="host-addr">{where(c)}</span>
                </span>
                <EnvChip env={c.environment} />
                <BraceMark side="right" />
              </button>
            );
          })
        )}
      </div>

      {error && !current && <div className="side-foot" role="alert">{error}</div>}
      {dirty ? (
        <div className="side-foot">
          <span>{t("common.unsaved")}</span>
          <button disabled={busy} onClick={discard}>{t("common.discard")}</button>
          {!current && saveButton}
        </div>
      ) : (
        connections.length > 0 && <div className="side-foot">{saved ? t("ssh.saved") : t("db.count", { n: connections.length })}</div>
      )}

      {visible && current && main && createPortal(
        <section className="page ssh-page" aria-label={t("db.detail")}>
          <div className="ws-bar">
            <h1>{dbLabel(current) || t("ssh.untitled")}</h1>
            <EnvChip env={current.environment} />
            <span className="ws-gap" />
            <button
              className="ghost rf-danger"
              disabled={busy}
              onClick={() => (confirmId === current.id ? remove(current.id) : setConfirmId(current.id))}
            >
              {confirmId === current.id ? t("ssh.deleteConfirm") : t("ssh.remove")}
            </button>
            <button disabled={busy} onClick={tryConnect}>{busy ? t("db.testing") : t("db.test")}</button>
            {saveButton}
            <button
              className="rf-primary"
              disabled={dirty || busy}
              title={dirty ? t("common.saveFirst") : undefined}
              onClick={() => connect(current)}
            >
              {t("db.open")}
            </button>
            <button className="sidebar-actions" title={t("git.close")} aria-label={t("git.close")} onClick={() => open("")}>
              <Icon name="x" size={14} />
            </button>
          </div>
          <div className="ssh-scroll db-form">
            {error && <p role="alert" className="db-note bad">{error}</p>}
            {test && <p role={test.ok ? "status" : "alert"} className={"db-note" + (test.ok ? " ok" : " bad")}>{test.text}</p>}
            <div className="ssh-form">
              <div className="w6">
                <span>{t("db.engine")}</span>
                <div className="seg db-seg" role="group" aria-label={t("db.engine")}>
                  {ENGINES.map((e) => (
                    <button
                      key={e.id}
                      aria-pressed={current.engine === e.id}
                      // 文件路径和库名不能互相顶替；端口回到新类型的默认值
                      onClick={() => e.id !== current.engine && patch({ engine: e.id, port: 0, database: "" })}
                    >
                      {e.label}
                    </button>
                  ))}
                </div>
              </div>
              {field("name", t("ssh.name"), current.engine === "sqlite" ? "w6" : "w3", t("ssh.namePlaceholder"))}
              {current.engine === "sqlite" ? (
                <div className="w6 ssh-key-row">
                  {field("database", t("db.file"), "", "D:\\data\\app.db")}
                  <button onClick={() => invoke<string | null>("db_pick_file").then((p) => p && patch({ database: p })).catch((e) => setError(String(e)))}>
                    {t("ssh.pick")}
                  </button>
                  <button onClick={() => invoke<string | null>("db_create_file").then((p) => p && patch({ database: p })).catch((e) => setError(dbError(e, t)))}>
                    {t("db.newFile")}
                  </button>
                </div>
              ) : (
                <>
                  {field("database", t("db.database"), "w3", current.engine === "mysql" ? t("db.allDatabases") : current.user)}
                  {field("host", t("ssh.host"), "w3", "127.0.0.1")}
                  <label className="w3">
                    <span>{t("ssh.port")}</span>
                    <input
                      className="mono"
                      type="number"
                      min={0}
                      max={65535}
                      value={current.port || ""}
                      placeholder={String(engineOf(current.engine).port)}
                      onChange={(e) => patch({ port: Math.min(65535, Math.max(0, Math.trunc(Number(e.target.value)) || 0)) })}
                    />
                  </label>
                  {field("user", t("ssh.user"), "w3")}
                  <label className="w3">
                    <span>{t("db.password")}</span>
                    <input
                      type="password"
                      autoComplete="off"
                      value={password}
                      placeholder={t("db.passwordHint")}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setTest(null);
                      }}
                    />
                  </label>
                </>
              )}
              <div className="w6">
                <span>{t("ssh.environment")}</span>
                <div className="seg db-seg" role="group" aria-label={t("ssh.environment")}>
                  {ENVS.map(([value, key]) => {
                    const on = current.environment === value;
                    return (
                      <button
                        key={value}
                        aria-pressed={on}
                        // 标成生产库时顺手把只读打开，之后仍可自己关掉
                        onClick={() => patch(on ? { environment: "" } : value === "production" ? { environment: value, readOnly: true } : { environment: value })}
                      >
                        {t(key)}
                      </button>
                    );
                  })}
                </div>
              </div>
              {current.engine !== "sqlite" && (
                <div className="w6">
                  <span>{t("db.tls")}</span>
                  <div className="seg db-seg" role="group" aria-label={t("db.tls")}>
                    {TLS.map((v) => (
                      <button key={v} aria-pressed={current.tls === v} onClick={() => patch({ tls: v })}>{t("db.tls." + v)}</button>
                    ))}
                  </div>
                  <p>{t(`db.tls.${current.tls}.tip`)}</p>
                </div>
              )}
            </div>
            <div className="db-options">
              {current.engine !== "sqlite" && (
                <>
                  {option(
                    t("db.ssh"),
                    sshSessions.length ? t("db.sshTip") : t("db.sshNone"),
                    !!current.sshSession,
                    (v) => patch({ sshSession: v ? sshSessions[0].id : "" }),
                    !sshSessions.length && !current.sshSession,
                  )}
                  {current.sshSession && (
                    <select className="fi db-ssh" aria-label={t("db.sshSession")} value={current.sshSession} onChange={(e) => patch({ sshSession: e.target.value })}>
                      {/* 引用的会话被删了也要显示出来，别悄悄换成第一个 */}
                      {!sshSessions.some((s) => s.id === current.sshSession) && <option value={current.sshSession}>{t("db.sshMissing")}</option>}
                      {sshSessions.map((s) => <option key={s.id} value={s.id}>{sshLabel(s)}</option>)}
                    </select>
                  )}
                </>
              )}
              {option(t("db.readOnly"), t("db.readOnlyTip"), current.readOnly, (v) => patch({ readOnly: v }))}
              {option(t("db.autoLimit"), t("db.autoLimitTip"), current.autoLimit, (v) => patch({ autoLimit: v }))}
            </div>
          </div>
        </section>,
        main,
      )}
    </section>
  );
}
