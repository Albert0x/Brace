import { useState } from "react";
import type { SavedQuery } from "../hooks/useDatabases";
import { useT } from "../i18n";
import Icon from "./Icon";
import { Dialog } from "./Overlay";

// 已存查询：上面存当前这条，下面取以前存的。按连接分开
export default function DbQueries({ sql, connectionId, queries, onSave, onLoad, onClose }: {
  sql: string;
  connectionId: string;
  queries: SavedQuery[];
  onSave: (next: SavedQuery[]) => Promise<void>;
  onLoad: (sql: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState("");
  const [confirmId, setConfirmId] = useState("");
  const [error, setError] = useState("");
  const mine = queries.filter((q) => q.connectionId === connectionId);

  const store = (next: SavedQuery[], done: () => void) => {
    setError("");
    onSave(next).then(done, (e) => setError(String(e)));
  };
  const add = () => {
    const n = name.trim();
    if (!n || !sql.trim()) return;
    // 同名就更新那一条，别攒出一排一样的名字
    const old = mine.find((q) => q.name === n);
    const next = old
      ? queries.map((q) => (q.id === old.id ? { ...q, sql } : q))
      : [...queries, { id: crypto.randomUUID(), connectionId, name: n, sql }];
    store(next, () => setName(""));
  };

  return (
    <Dialog title={t("db.queries")} icon="star" onClose={onClose} actions={<button onClick={onClose}>{t("git.close")}</button>}>
      <div className="db-queries">
        <div className="db-query-new">
          <input
            className="fi"
            data-autofocus
            value={name}
            maxLength={80}
            disabled={!sql.trim()}
            placeholder={t(sql.trim() ? "db.queryName" : "db.queryEmpty")}
            aria-label={t("db.queryName")}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && add()}
          />
          <button className="rf-primary" disabled={!name.trim() || !sql.trim()} onClick={add}>{t("db.querySave")}</button>
        </div>
        <p>{t("db.queryPlain")}</p>
        {error && <p role="alert">{error}</p>}
        {mine.map((q) => (
          <div key={q.id} className="db-query-row">
            <button className="plain" title={q.sql.slice(0, 500)} onClick={() => onLoad(q.sql)}>
              <strong>{q.name}</strong>
              <span>{q.sql.replace(/\s+/g, " ").slice(0, 120)}</span>
            </button>
            <button
              className="sidebar-actions"
              title={t(confirmId === q.id ? "ssh.deleteConfirm" : "ssh.remove")}
              aria-label={t(confirmId === q.id ? "ssh.deleteConfirm" : "ssh.remove") + " " + q.name}
              onClick={() => (confirmId === q.id ? store(queries.filter((x) => x.id !== q.id), () => setConfirmId("")) : setConfirmId(q.id))}
            >
              <Icon name="trash" size={14} style={confirmId === q.id ? { color: "var(--ht-danger)" } : undefined} />
            </button>
          </div>
        ))}
        {mine.length === 0 && <div className="git-empty">{t("db.queryNone")}</div>}
      </div>
    </Dialog>
  );
}
