import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useLang } from "../i18n";
import type { DbConnection, DbInfo } from "../hooks/useDatabases";
import EnvChip from "./EnvChip";
import { BraceMark } from "./Icon";
import { dbError } from "./dbSql";
import "./remote.css";

interface Host {
  host: string;
  user: string;
  port: number;
  keyPath: string;
  fingerprint: string;
  trusted: boolean;
}

// 连接数据库。要走 SSH 隧道而那台服务器还没登录时，先在这里核对指纹、登录 SSH
export default function DbLogin({ active, connection, label, offline, secret, onConnected, onEdit }: {
  active: boolean;
  connection: DbConnection | undefined;
  label: string;
  offline: boolean;
  secret: () => string | undefined;
  onConnected: (id: string, info: DbInfo) => void;
  onEdit: () => void;
}) {
  const { t } = useLang();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [host, setHost] = useState<Host | null>(null);
  const [verified, setVerified] = useState(false);
  const password = useRef<HTMLInputElement>(null);
  const sshSecret = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  // 登录好了但还没交给数据库会话的 SSH 连接。放弃连接时要关掉
  const sshId = useRef("");
  const sqlite = connection?.engine === "sqlite";

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (sshId.current) void invoke("remote_close", { id: sshId.current }).catch(console.warn);
    };
  }, []);

  const connect = async (db: string) => {
    if (!connection || busy) return;
    setBusy(true);
    setError("");
    try {
      if (host) {
        if (!host.trusted && !verified) return;
        const id = crypto.randomUUID();
        const request = invoke("remote_login", { sessionId: connection.sshSession, id, host, secret: sshSecret.current?.value ?? "" });
        if (sshSecret.current) sshSecret.current.value = "";
        await request;
        sshId.current = id;
        setHost(null);
      }
      const id = crypto.randomUUID();
      const info = await invoke<DbInfo>("db_open", { id, connectionId: connection.id, password: db, sshId: sshId.current || null });
      sshId.current = "";
      // 连接途中标签已经关掉，别留一条没人管的会话
      if (!alive.current) return void invoke("db_close", { id }).catch(console.warn);
      if (password.current) password.current.value = "";
      onConnected(id, info);
    } catch (e) {
      if (!alive.current) return;
      if (String(e) !== "sshNeeded") return setError(dbError(e, t));
      try {
        const h = await invoke<Host>("remote_probe", { sessionId: connection.sshSession });
        if (alive.current) {
          setHost(h);
          setVerified(false);
        }
      } catch (e) {
        if (alive.current) setError(dbError(e, t));
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  // SQLite 没有密码可输，直接打开；从连接页带了密码过来的也不用再问一遍
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !connection || offline) return;
    started.current = true;
    const given = secret();
    if (given && password.current) password.current.value = given;
    if (given || sqlite) void connect(given ?? "");
  });

  return (
    <section className="rf-login db-login">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void connect(password.current?.value ?? "");
        }}
      >
        <h1>{t(offline ? "db.offlineTitle" : "db.connectTitle", { name: label })}<EnvChip env={connection?.environment} /></h1>
        {!connection ? (
          <p>{t("db.err.removed")}</p>
        ) : (
          <>
            <p>{offline ? t("db.offlineBody") : sqlite ? connection.database : `${connection.user ? connection.user + "@" : ""}${connection.host}${connection.database ? "/" + connection.database : ""}`}</p>
            {host && (
              <>
                <p>{host.trusted ? t("db.sshLogin") : t("db.sshVerify")}</p>
                <div className="fingerprint">
                  <BraceMark side="left" />
                  <div>
                    <span>{host.user}@{host.host}:{host.port}</span>
                    <code>{host.fingerprint}</code>
                  </div>
                  <BraceMark side="right" />
                </div>
                {!host.trusted && (
                  <label className="check">
                    <input type="checkbox" checked={verified} onChange={(e) => setVerified(e.target.checked)} />
                    {t("db.sshTrust")}
                  </label>
                )}
                <label>
                  {t(host.keyPath ? "db.sshPassphrase" : "db.sshPassword")}
                  <input ref={sshSecret} type="password" autoComplete="off" autoFocus={active} required={!host.keyPath} disabled={busy} />
                </label>
              </>
            )}
            {!sqlite && (
              <label>
                {t("db.dbPassword")}
                <input ref={password} type="password" autoComplete="off" autoFocus={active && !host} disabled={busy} />
              </label>
            )}
          </>
        )}
        {error && <div role="alert">{error}</div>}
        <div className="rf-actions">
          {connection && !sqlite && <small>{t("db.passwordOnce")}</small>}
          <button type="button" disabled={busy} onClick={onEdit}>{t("db.editConnection")}</button>
          {connection && (
            <button className="rf-primary" disabled={busy || (!!host && !host.trusted && !verified)}>
              {busy ? t("db.connecting") : offline ? t("db.reconnect") : t("db.connect")}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}
