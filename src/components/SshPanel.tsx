import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useLang } from "../i18n";
import {
  emptySshSession,
  saveSshSessions,
  sshLabel,
  type SshSession,
} from "../hooks/useSshSessions";

// SSH 会话编辑面板。
//
// 这里管的只是「怎么拼那条 ssh 命令」——主机、端口、用户、密钥路径。
// 两种连接模式共用服务器列表。密码只在工作区登录时输入。
//
// 端口、用户、密钥留空是有意义的：留空就不往命令行里加对应参数，
// 让 ~/.ssh/config 说话。用户在那儿配好的 Host 别名和 ProxyJump 不该被我们覆盖。
export default function SshPanel({
  sessions: incoming,
  clientPath,
  onChanged,
  onConnect,
}: {
  sessions: SshSession[];
  clientPath: string | null;
  onChanged: () => void;
  onConnect: (s: SshSession) => void;
}) {
  const { t } = useLang();
  const [query,setQuery] = useState("");
  const importAliases = async () => {
    try {
      const aliases=await invoke<string[]>("ssh_import_aliases");
      const added=aliases.filter(host=>!sessions.some(s=>s.host===host))
        .map(host=>({...emptySshSession(),host,group:"OpenSSH"}));
      if(!added.length) {setError(t("ssh.noNewAliases"));return;}
      setSessions(prev=>[...prev,...added]);
      setDirty(true);setSelectedId(added[0].id);setQuery("");setError("");
    }catch(e){setError(String(e));}
  };
  const [sessions, setSessions] = useState<SshSession[]>(incoming);
  const [selectedId, setSelectedId] = useState<string>(incoming[0]?.id ?? "");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  // 记的是「哪个会话在等第二次点击」。换了选中项自然就不匹配了，免得删错
  const [confirmId, setConfirmId] = useState("");

  // 面板重新打开时同步外面的最新数据，但正在编辑的内容不能被冲掉
  useEffect(() => {
    if (!dirty) {
      setSessions(incoming);
      setSelectedId((cur) => (incoming.some((s) => s.id === cur) ? cur : incoming[0]?.id ?? ""));
    }
  }, [incoming, dirty]);

  const recent = (s:SshSession) => Number(localStorage.getItem("ssh-recent:"+s.id) || 0);
  const current = sessions.find((s) => s.id === selectedId);

  const patch = (id: string, field: keyof SshSession, value: string | number | boolean) => {
    setSessions((list) =>
      list.map((s) => (s.id === id ? { ...s, [field]: value } : s)),
    );
    setDirty(true);
    setSaved(false);
    setError("");
  };

  const add = () => {
    setQuery("");
    const s = emptySshSession();
    setSessions((list) => [...list, s]);
    setSelectedId(s.id);
    setDirty(true);
    setSaved(false);
  };

  const remove = (id: string) => {
    setSessions((list) => {
      const next = list.filter((s) => s.id !== id);
      setSelectedId((cur) => (cur === id ? next[0]?.id ?? "" : cur));
      return next;
    });
    setDirty(true);
    setSaved(false);
  };

  const save = () => {
    if (!dirty || busy) return;
    // 主机地址是唯一不能缺的字段——没有它拼不出命令。在这儿拦下来，
    // 而不是等用户点了新建标签才看见后端报错
    const blank = sessions.find((s) => !s.host.trim());
    if (blank) {
      setError(t("ssh.needHost", { name: sshLabel(blank) || t("ssh.untitled") }));
      return;
    }
    setBusy(true);
    setError("");
    saveSshSessions(sessions.map((s) => ({ ...s, host: s.host.trim() })))
      .then(() => {
        setDirty(false);
        setSaved(true);
        onChanged();
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };



  // 生产环境的会话在列表里标红，和标签页上的颜色一致，免得手一快连错机器
  const chipClass = (s: SshSession) =>
    "prof-chip" +
    (s.id === selectedId ? " selected" : "") +
    (s.environment === "production" ? " ssh-production" : "");

  const shown = sessions
    .filter((s) =>
      [s.name, s.host, s.group, s.user, s.environment]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()),
    )
    .sort(
      (a, b) =>
        Number(!!b.favorite) - Number(!!a.favorite) ||
        recent(b) - recent(a) ||
        (a.group || "").localeCompare(b.group || ""),
    );

  return (
    <div className="ssh-settings">
      <h2 className="settings-h2">{t("settings.ssh")}</h2>
      <p className="settings-sub">{t("ssh.sub")}</p>

      <div className="settings-section-title">{t("ssh.list")}</div>
      {/* 会话少的时候搜索框只是噪音，多了才需要 */}
      {sessions.length > 5 && (
        <input
          className="prof-name ssh-search"
          placeholder={t("ssh.search")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="prof-chips">
        {shown.map((s) => (
          <button
            key={s.id}
            className={chipClass(s)}
            title={s.user.trim() ? t("ssh.doubleClick") : undefined}
            onClick={() => setSelectedId(s.id)}
            onDoubleClick={() => {
              if (!dirty && !busy && s.user.trim()) onConnect(s);
            }}
          >
            {s.favorite && <span className="ssh-star">★</span>}
            {s.group && <span className="ssh-group">{s.group} /</span>}
            {sshLabel(s) || t("ssh.untitled")}
          </button>
        ))}
        <button className="prof-chip prof-chip-add" onClick={add}>
          ＋ {t("ssh.new")}
        </button>
      </div>
      {(clientPath || current) && (
        <div className="prof-tpl-row ssh-tools">
          {clientPath && (
            <button className="prof-btn" disabled={busy} onClick={importAliases}>
              {t("ssh.import")}
            </button>
          )}
          {current && (
            <button
              className="prof-btn"
              disabled={busy}
              onClick={() => {
                const next = { ...current, id: crypto.randomUUID(), name: sshLabel(current) + " (2)" };
                setSessions([...sessions, next]);
                setSelectedId(next.id);
                setDirty(true);
                setQuery("");
              }}
            >
              {t("ssh.duplicate")}
            </button>
          )}
        </div>
      )}

      {current && (
        <>
          <div className="settings-section-title">{t("ssh.detail")}</div>
          <div className="ssh-form">
            <label>
              <span>{t("ssh.host")}</span>
              <input
                value={current.host}
                spellCheck={false}
                placeholder="example.com"
                onChange={(e) => patch(current.id, "host", e.target.value)}
              />
            </label>
            <label>
              <span>{t("ssh.port")}</span>
              <input
                type="number"
                min={0}
                max={65535}
                value={current.port || ""}
                placeholder="22"
                onChange={(e) => patch(current.id, "port", Number(e.target.value) || 0)}
              />
            </label>
            <label>
              <span>{t("ssh.user")}</span>
              <input
                value={current.user}
                spellCheck={false}
                placeholder={t("ssh.inheritConfig")}
                onChange={(e) => patch(current.id, "user", e.target.value)}
              />
            </label>
            <label>
              <span>{t("ssh.name")}</span>
              <input
                value={current.name}
                spellCheck={false}
                placeholder={t("ssh.namePlaceholder")}
                onChange={(e) => patch(current.id, "name", e.target.value)}
              />
            </label>
            <label className="ssh-wide">
              <span>{t("ssh.keyPath")}</span>
              <span className="ssh-key-row">
                <input
                  value={current.keyPath}
                  spellCheck={false}
                  placeholder={t("ssh.keyPlaceholder")}
                  onChange={(e) => patch(current.id, "keyPath", e.target.value)}
                />
                <button
                  type="button"
                  className="prof-btn"
                  onClick={() =>
                    invoke<string | null>("remote_pick_key")
                      .then((path) => {
                        if (path) patch(current.id, "keyPath", path);
                      })
                      .catch((e) => setError(String(e)))
                  }
                >
                  {t("ssh.pick")}
                </button>
              </span>
            </label>
            <label>
              <span>{t("ssh.group")}</span>
              <input
                value={current.group ?? ""}
                placeholder={t("ssh.inheritConfig")}
                onChange={(e) => patch(current.id, "group", e.target.value)}
              />
            </label>
            <label>
              <span>{t("ssh.environment")}</span>
              <select
                className="lang-select"
                value={current.environment ?? ""}
                onChange={(e) => patch(current.id, "environment", e.target.value)}
              >
                <option value="">—</option>
                <option value="test">{t("ssh.envTest")}</option>
                <option value="staging">{t("ssh.envStaging")}</option>
                <option value="production">{t("ssh.envProduction")}</option>
              </select>
            </label>
            <label className="ssh-wide">
              <span>{t("ssh.note")}</span>
              <input
                value={current.note}
                spellCheck={false}
                onChange={(e) => patch(current.id, "note", e.target.value)}
              />
            </label>
          </div>

          <div className="set-row">
            <div className="set-row-text">
              <div className="set-row-title">{t("ssh.favorite")}</div>
              <div className="set-row-desc">{t("ssh.favoriteDesc")}</div>
            </div>
            <button
              className={"toggle" + (current.favorite ? " on" : "")}
              aria-pressed={!!current.favorite}
              onClick={() => patch(current.id, "favorite", !current.favorite)}
            >
              <span className="toggle-knob" />
            </button>
          </div>

          <p className="settings-hint">{t("ssh.noPassword")}</p>
          {clientPath && <p className="settings-hint">{t("ssh.blankMeansConfig")}</p>}
        </>
      )}

      {error && <p className="prof-error">{error}</p>}
      {saved && !dirty && <p className="prof-ok">{t("ssh.saved")}</p>}
      {/* 置灰的「打开工作区」只有悬停提示，用户会以为根本没有测试入口 */}
      {current && dirty && <p className="settings-hint">{t("ssh.saveToOpen")}</p>}

      <div className="prof-actions">
        {current ? (
          <button
            className="prof-btn prof-btn-danger"
            onClick={() => {
              if (confirmId !== current.id) return setConfirmId(current.id);
              setConfirmId("");
              remove(current.id);
            }}
          >
            {confirmId === current.id ? t("ssh.deleteConfirm") : t("ssh.remove")}
          </button>
        ) : (
          <span />
        )}
        <div className="ssh-actions-right">
          {current && (
            <button
              className="prof-btn"
              disabled={dirty || busy || !current.user.trim()}
              title={dirty ? t("ssh.saveFirst") : undefined}
              onClick={() => onConnect(current)}
            >
              {t("ssh.workspace")}
            </button>
          )}
          <button className="prof-btn primary" disabled={!dirty || busy} onClick={save}>
            {busy ? t("ssh.saving") : t("ssh.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
