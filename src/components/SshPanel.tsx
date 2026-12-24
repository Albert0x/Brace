import { Fragment, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useLang } from "../i18n";
import {
  emptySshSession,
  saveSshSessions,
  sshLabel,
  type SshSession,
} from "../hooks/useSshSessions";
import EnvChip from "./EnvChip";
import Icon, { BraceMark } from "./Icon";
import { groupSessions } from "./sshView";
import "./controls.css";
import "./remote.css";

const ENVS = [
  ["test", "ssh.envTest"],
  ["staging", "ssh.envStaging"],
  ["production", "ssh.envProduction"],
] as const;

const recent = (id: string) => Number(localStorage.getItem("ssh-recent:" + id) || 0);

// SSH 会话页：侧栏列出会话，点开的那个在主区编辑。
//
// 这里管的只是「怎么拼那条 ssh 命令」——主机、端口、用户、密钥路径。
// 两种连接模式共用服务器列表。密码只在工作区登录时输入。
//
// 端口、用户、密钥留空是有意义的：留空就不往命令行里加对应参数，
// 让 ~/.ssh/config 说话。用户在那儿配好的 Host 别名和 ProxyJump 不该被我们覆盖。
export default function SshPanel({
  visible,
  main,
  sessions: incoming,
  clientPath,
  onChanged,
  onConnect,
}: {
  // 切到别的侧栏页时只隐藏不卸载，没保存的修改还在
  visible: boolean;
  main: HTMLElement | null; // 编辑表单画在主区
  sessions: SshSession[];
  clientPath: string | null;
  onChanged: () => void | Promise<void>;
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
      setDirty(true);setQuery("");setError("");open(added[0].id);
    }catch(e){setError(String(e));}
  };
  const [sessions, setSessions] = useState<SshSession[]>(incoming);
  // 正在主区编辑的会话，空串表示没打开
  const [openId, setOpenId] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  // 记的是「哪个会话在等第二次点击」。换了选中项自然就不匹配了，免得删错
  const [confirmId, setConfirmId] = useState("");

  // 同步外面的最新数据，但正在编辑的内容不能被冲掉
  useEffect(() => {
    if (!dirty) setSessions(incoming);
  }, [incoming, dirty]);

  const current = sessions.find((s) => s.id === openId);
  const groups = groupSessions(sessions, query, recent);

  const open = (id: string) => {
    setOpenId(id);
    setConfirmId("");
  };
  const connect = (s: SshSession) => {
    open("");
    onConnect(s);
  };
  const discard = () => {
    setSessions(incoming);
    setDirty(false);
    setError("");
  };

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
    open(s.id);
    setDirty(true);
    setSaved(false);
  };

  const duplicate = () => {
    if (!current) return;
    const next = { ...current, id: crypto.randomUUID(), name: sshLabel(current) + " (2)" };
    setQuery("");
    setSessions((list) => [...list, next]);
    open(next.id);
    setDirty(true);
    setSaved(false);
  };

  const remove = (id: string) => {
    setSessions((list) => list.filter((s) => s.id !== id));
    open("");
    setDirty(true);
    setSaved(false);
  };

  const save = () => {
    if (!dirty || busy) return;
    // 主机地址是唯一不能缺的字段——没有它拼不出命令。在这儿拦下来，
    // 而不是等用户点了新建标签才看见后端报错
    const blank = sessions.find((s) => !s.host.trim());
    if (blank) {
      open(blank.id);
      setError(t("ssh.needHost", { name: sshLabel(blank) || t("ssh.untitled") }));
      return;
    }
    setBusy(true);
    setError("");
    saveSshSessions(sessions.map((s) => ({ ...s, host: s.host.trim() })))
      // 等外面读回新列表再退出编辑状态，否则会闪一下保存前的旧数据
      .then(() => onChanged())
      .then(() => {
        setDirty(false);
        setSaved(true);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };


  const button = (
    <button className="rf-primary" disabled={!dirty || busy} onClick={save}>
      {busy ? t("ssh.saving") : t("ssh.save")}
    </button>
  );

  const row = (s: SshSession) => {
    const on = s.id === openId;
    return (
      <button
        key={s.id}
        className={"host-row" + (on ? " selected" : "")}
        aria-pressed={on}
        title={s.user.trim() ? t("ssh.doubleClick") : undefined}
        onClick={() => open(s.id)}
        onDoubleClick={() => {
          if (!dirty && !busy && s.user.trim()) connect(s);
        }}
      >
        <BraceMark side="left" />
        <Icon name={s.favorite ? "star" : "server"} size={15} className={s.favorite ? "host-star" : "host-icon"} />
        <span className="host-text">
          <span>{sshLabel(s) || t("ssh.untitled")}</span>
          <span className="host-addr">{(s.user.trim() ? s.user.trim() + "@" : "") + s.host}</span>
        </span>
        <EnvChip env={s.environment} />
        <BraceMark side="right" />
      </button>
    );
  };

  return (
    <section className="side-page ssh-page" hidden={!visible}>
      <div className="sidebar-head">
        <span>{t("ssh.list")}</span>
        {clientPath && (
          <button className="sidebar-actions" disabled={busy} title={t("ssh.import")} aria-label={t("ssh.import")} onClick={importAliases}>
            <Icon name="download" size={14} />
          </button>
        )}
        <button className="sidebar-actions" disabled={busy} title={t("ssh.new")} aria-label={t("ssh.new")} onClick={add}>
          <Icon name="plus" size={15} />
        </button>
      </div>
      {sessions.length > 0 && (
        <div className="hist-bar">
          <label className="search-box">
            <Icon name="search" size={14} />
            <input
              value={query}
              placeholder={t("ssh.search")}
              aria-label={t("ssh.search")}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>
      )}

      <div className="hist-list">
        {sessions.length === 0 ? (
          <div className="git-empty">
            <p>{t("ssh.sub")}</p>
            <button onClick={add}>{t("ssh.new")}</button>
          </div>
        ) : groups.length === 0 ? (
          <div className="git-empty">{t("ssh.noMatch")}</div>
        ) : (
          groups.map((g) => (
            <Fragment key={g.kind + g.name}>
              {/* 只有「未分组」一组时，组头没有信息量 */}
              {!(groups.length === 1 && g.kind === "ungrouped") && (
                <h3 className="hist-day">
                  {g.kind === "favorite" ? t("ssh.favorite") : g.name || t("ssh.ungrouped")}
                </h3>
              )}
              {g.items.map(row)}
            </Fragment>
          ))
        )}
      </div>

      {error && <div className="side-foot" role="alert">{error}</div>}
      {/* 删除和导入也要保存才生效，而删完之后主区的表单已经关了，所以保存入口在这儿也得有 */}
      {dirty ? (
        <div className="side-foot">
          <span>{t("common.unsaved")}</span>
          <button disabled={busy} onClick={discard}>{t("common.discard")}</button>
          {!current && button}
        </div>
      ) : (
        sessions.length > 0 && <div className="side-foot">{saved ? t("ssh.saved") : t("ssh.doubleClick")}</div>
      )}

      {visible && current && main && createPortal(
        <section className="page ssh-page ssh-detail" aria-label={t("ssh.detail")}>
          <div className="ws-bar">
            <h1>{sshLabel(current) || t("ssh.untitled")}</h1>
            <EnvChip env={current.environment} />
            <span className="ws-gap" />
            <button className="ghost" disabled={busy} onClick={duplicate}>{t("ssh.duplicate")}</button>
            <button
              className="ghost rf-danger"
              disabled={busy}
              onClick={() => {
                if (confirmId !== current.id) return setConfirmId(current.id);
                setConfirmId("");
                remove(current.id);
              }}
            >
              {confirmId === current.id ? t("ssh.deleteConfirm") : t("ssh.remove")}
            </button>
            {button}
            <button
              className="rf-primary"
              disabled={dirty || busy || !current.user.trim()}
              title={dirty ? t("common.saveFirst") : undefined}
              onClick={() => connect(current)}
            >
              {t("ssh.workspace")}
            </button>
            <button className="sidebar-actions" title={t("git.close")} aria-label={t("git.close")} onClick={() => open("")}>
              <Icon name="x" size={14} />
            </button>
          </div>
          <div className="ssh-scroll">
            <div className="ssh-form">
              <label className="w3">
                <span>{t("ssh.name")}</span>
                <input
                  value={current.name}
                  spellCheck={false}
                  placeholder={t("ssh.namePlaceholder")}
                  onChange={(e) => patch(current.id, "name", e.target.value)}
                />
              </label>
              <label className="w3">
                <span>{t("ssh.group")}</span>
                <input
                  value={current.group ?? ""}
                  placeholder={t("ssh.inheritConfig")}
                  onChange={(e) => patch(current.id, "group", e.target.value)}
                />
              </label>
              <label className="w3">
                <span>{t("ssh.host")}</span>
                <input
                  className="mono"
                  value={current.host}
                  spellCheck={false}
                  placeholder="example.com"
                  onChange={(e) => patch(current.id, "host", e.target.value)}
                />
              </label>
              <label className="w2">
                <span>{t("ssh.user")}</span>
                <input
                  className="mono"
                  value={current.user}
                  spellCheck={false}
                  placeholder={t("ssh.inheritConfig")}
                  onChange={(e) => patch(current.id, "user", e.target.value)}
                />
              </label>
              <label>
                <span>{t("ssh.port")}</span>
                <input
                  className="mono"
                  type="number"
                  min={0}
                  max={65535}
                  value={current.port || ""}
                  placeholder="22"
                  onChange={(e) => patch(current.id, "port", Number(e.target.value) || 0)}
                />
              </label>
              <div className="w6 ssh-key-row">
                <label>
                  <span>{t("ssh.keyPath")}</span>
                  <input
                    className="mono"
                    value={current.keyPath}
                    spellCheck={false}
                    placeholder={t("ssh.keyPlaceholder")}
                    onChange={(e) => patch(current.id, "keyPath", e.target.value)}
                  />
                </label>
                <button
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
              </div>
              <p className="w6">{t("ssh.noPassword")}</p>
              <div className="w6">
                <span>{t("ssh.environment")}</span>
                <div className="seg" role="group" aria-label={t("ssh.environment")}>
                  {ENVS.map(([value, key]) => {
                    const on = current.environment === value;
                    return (
                      // 再点一次取消，回到「没标环境」
                      <button key={value} aria-pressed={on} onClick={() => patch(current.id, "environment", on ? "" : value)}>
                        {t(key)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <label className="w6">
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
                aria-label={t("ssh.favorite")}
                onClick={() => patch(current.id, "favorite", !current.favorite)}
              >
                <span className="toggle-knob" />
              </button>
            </div>
            {/* 置灰的「打开工作区」只有悬停提示，用户会以为根本没有测试入口 */}
            {dirty && <p>{t("ssh.saveToOpen")}</p>}
            {clientPath && <p>{t("ssh.blankMeansConfig")}</p>}
          </div>
        </section>,
        main,
      )}
    </section>
  );
}
