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
  const { t, lang } = useLang();
  const zh = lang === "zh";
  const [query,setQuery] = useState("");
  const importAliases = async () => {
    try {
      const aliases=await invoke<string[]>("ssh_import_aliases");
      const added=aliases.filter(host=>!sessions.some(s=>s.host===host))
        .map(host=>({...emptySshSession(),host,group:"OpenSSH"}));
      if(!added.length) {setError(zh?"没有可导入的新别名":"No new aliases");return;}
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



  return (
    <div className="settings-section">
      <p className="settings-hint">{t("ssh.sub")}</p>

      <div className="settings-section-title">{t("ssh.list")}</div>
      <input className="hist-search" placeholder={zh?"搜索名称、地址或分组":"Search hosts or groups"} value={query} onChange={e=>setQuery(e.target.value)}/>
      <div className="prof-list">
        {sessions.filter(s=>[s.name,s.host,s.group,s.user,s.environment].join(" ").toLowerCase().includes(query.toLowerCase()))
          .sort((a,b)=>Number(!!b.favorite)-Number(!!a.favorite)||recent(b)-recent(a)||(a.group||"").localeCompare(b.group||"")).map((s) => (
          <div
            key={s.id}
            className={"prof-list-item" + (s.id === selectedId ? " selected" : "")}
            onDoubleClick={()=>{if(!dirty && !busy && s.user.trim())onConnect(s);}}
            onClick={() => setSelectedId(s.id)}
          >
            <span className={s.environment==="production"?"ssh-production":""}>{s.favorite?"★ ":""}{s.group && s.group+" / "}{sshLabel(s) || t("ssh.untitled")} {s.environment}</span>
            <button
              className="prof-del"
              title={t("ssh.remove")}
              onClick={(e) => {
                e.stopPropagation();
                remove(s.id);
              }}
            >
              ×
            </button>
          </div>
        ))}
        {clientPath && <button className="bg-btn" disabled={busy} onClick={importAliases}>{zh?"导入 SSH 别名":"Import aliases"}</button>}
        {current && <button className="bg-btn" disabled={busy} onClick={()=>{
          const next={...current,id:crypto.randomUUID(),name:sshLabel(current)+" (2)"};
          setSessions([...sessions,next]);setSelectedId(next.id);setDirty(true);setQuery("");
        }}>{zh?"复制会话":"Duplicate"}</button>}
        <button className="bg-btn" onClick={add}>
          {t("ssh.new")}
        </button>
      </div>

      {current && (
        <>
          <div className="settings-section-title">{t("ssh.detail")}</div>
          <div className="ssh-form">
            <label>{zh?"分组":"Group"}<input value={current.group??""} onChange={e=>patch(current.id,"group",e.target.value)}/></label>
            <label>{zh?"环境":"Environment"}<select value={current.environment??""} onChange={e=>patch(current.id,"environment",e.target.value)}>
              <option value="">—</option><option value="test">{zh?"测试":"Test"}</option><option value="staging">{zh?"预发布":"Staging"}</option><option value="production">{zh?"生产":"Production"}</option>
            </select></label>
            <label>
              <span>{t("ssh.name")}</span>
              <input
                value={current.name}
                spellCheck={false}
                placeholder={t("ssh.namePlaceholder")}
                onChange={(e) => patch(current.id, "name", e.target.value)}
              />
            </label>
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
              <span>{t("ssh.user")}</span>
              <input
                value={current.user}
                spellCheck={false}
                placeholder={t("ssh.inheritConfig")}
                onChange={(e) => patch(current.id, "user", e.target.value)}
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
                onChange={(e) =>
                  patch(current.id, "port", Number(e.target.value) || 0)
                }
              />
            </label>
            <label>
              <span>{t("ssh.keyPath")} <button type="button" className="bg-btn" onClick={() =>
                invoke<string | null>("remote_pick_key").then(path => {
                  if (path) patch(current.id, "keyPath", path);
                }).catch(e => setError(String(e)))
              }>{t("ssh.pick")}</button></span>
              <input
                value={current.keyPath}
                spellCheck={false}
                placeholder={t("ssh.inheritConfig")}
                onChange={(e) => patch(current.id, "keyPath", e.target.value)}
              />
            </label>
            <label>
              <span>{t("ssh.note")}</span>
              <input
                value={current.note}
                spellCheck={false}
                onChange={(e) => patch(current.id, "note", e.target.value)}
              />
            </label>
          </div>
          {clientPath && <p className="settings-hint">{t("ssh.blankMeansConfig")}</p>}
          <label><input type="checkbox" checked={!!current.favorite} onChange={e=>patch(current.id,"favorite",e.target.checked)}/> ★ {zh?"收藏":"Favorite"}</label>
          <p className="settings-hint">{t("ssh.noPassword")}</p>
        </>
      )}

      {error && <p className="settings-error">{error}</p>}

      <div className="bg-controls">
        <button className="bg-btn" disabled={!dirty || busy} onClick={save}>
          {busy ? t("ssh.saving") : t("ssh.save")}
        </button>
        {current && <button className="bg-btn" disabled={dirty || busy || !current.user.trim()} onClick={() => onConnect(current)}>{t("ssh.workspace")}</button>}
        {saved && !dirty && <span className="settings-hint">{t("ssh.saved")}</span>}
      </div>
    </div>
  );
}
