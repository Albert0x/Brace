import { useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../i18n";
import Icon, { BraceMark } from "./Icon";
import {
  saveProfiles,
  type Profile,
  type ProfileStore,
  type ProfileVar,
} from "../hooks/useProfiles";
import "./controls.css";
import "./settings.css";

// 变量名里带这些词的默认按密钥处理（落盘加密 + 界面隐藏）
const SECRET_HINT = /(TOKEN|KEY|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;

const V = (key: string, secret = SECRET_HINT.test(key)): ProfileVar => ({
  key,
  value: "",
  secret,
  hasValue: false,
});

// 预设模板：只是往表里填几个常见变量名，值还得用户自己填
const TEMPLATES: Record<string, ProfileVar[]> = {
  claude: [
    V("ANTHROPIC_BASE_URL"),
    V("ANTHROPIC_AUTH_TOKEN"),
    V("ANTHROPIC_MODEL"),
  ],
  codex: [V("OPENAI_BASE_URL"), V("OPENAI_API_KEY")],
  proxy: [
    V("HTTP_PROXY"),
    V("HTTPS_PROXY"),
    V("ALL_PROXY"),
    { ...V("NO_PROXY"), value: "localhost,127.0.0.1" },
  ],
};

// AI 起草命令 / 远程排障用的 OpenAI 兼容端点预设。点了就覆盖地址和模型（非密钥，用户明确点的），
// 密钥只补空行不碰已有值。模型名只给长期稳定的别名，OpenAI 的留空让用户自己填
const AI_PRESETS: Record<string, { base: string; model: string }> = {
  openai: { base: "https://api.openai.com/v1", model: "" },
  deepseek: { base: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  qwen: { base: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
};

// 环境变量配置组页：侧栏列出配置组，选中的那个在主区编辑。
// 数据和状态栏那颗徽标共用 incoming 一份：各读各的话，状态栏切了组，
// 这边再保存就会把「当前使用」写回旧的
export default function ProfilePanel({
  visible,
  main,
  incoming,
  onChanged,
  onSwitch,
  onClose,
}: {
  visible: boolean; // 切到别的侧栏页时只隐藏不卸载，没保存的修改还在
  main: HTMLElement | null;
  incoming: ProfileStore;
  onChanged: () => void | Promise<void>;
  onSwitch: (id: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  // null = 没有未保存的修改，直接显示 incoming
  const [draft, setDraft] = useState<Profile[] | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  // 记的是「哪个配置组在等第二次点击」，换了选中项自然就不匹配了，免得删错组
  const [confirmId, setConfirmId] = useState("");

  const dirty = draft !== null;
  const profiles = draft ?? incoming.profiles;
  const { activeId } = incoming;
  const current =
    profiles.find((p) => p.id === selected) ??
    profiles.find((p) => p.id === activeId) ??
    profiles[0] as Profile | undefined;

  const edit = (fn: (list: Profile[]) => Profile[]) => {
    setDraft((d) => fn(d ?? incoming.profiles));
    setSaved(false);
    setError("");
  };
  const patch = (fn: (p: Profile) => Profile) => {
    if (!current) return;
    // 默认选中跟着「使用中」走；一旦动手改就钉住，免得状态栏切组时编辑区跳到别的组
    setSelected(current.id);
    edit((list) => list.map((p) => (p.id === current.id ? fn(p) : p)));
  };
  const setVars = (fn: (vars: ProfileVar[]) => ProfileVar[]) =>
    patch((p) => ({ ...p, vars: fn(p.vars) }));

  const select = (id: string) => {
    setSelected(id);
    setConfirmId("");
  };

  const addProfile = () => {
    const id = crypto.randomUUID();
    edit((list) => [...list, { id, name: "", vars: [V("")] }]);
    select(id);
  };

  const persist = (next: Profile[]) => {
    setBusy(true);
    setError("");
    return (
      saveProfiles({
        ...incoming,
        profiles: next,
        // 删掉的正好是当前生效的那个，别留个指向空气的 id
        activeId: next.some((p) => p.id === activeId) ? activeId : "",
      })
        // 重新读一次，让 secret 的 hasValue 反映真实落盘状态，读回来之后才退出编辑状态
        .then(() => onChanged())
        .then(() => {
          setDraft(null);
          setSaved(true);
        })
        .catch((e) => setError(String(e)))
        .finally(() => setBusy(false))
    );
  };

  // 删除做成两段式（点一次问、再点才删），不用 window.confirm——
  // 那是个原生阻塞弹窗，跟面板其它交互的观感也对不上
  const deleteProfile = () => {
    if (!current) return;
    if (confirmId !== current.id) {
      setConfirmId(current.id);
      return;
    }
    const next = profiles.filter((p) => p.id !== current.id);
    setDraft(next);
    select("");
    // 删除直接落盘，不留在未保存状态里等用户再点一次保存
    void persist(next);
  };

  // 模板：已存在的变量名不重复添加
  const applyTemplate = (name: string) =>
    setVars((vars) => {
      const have = new Set(vars.map((v) => v.key.trim().toUpperCase()));
      const add = TEMPLATES[name].filter((v) => !have.has(v.key.toUpperCase()));
      // 顺手清掉用户没填名字的空行，避免模板追加后表里夹着一堆空行
      return [...vars.filter((v) => v.key.trim()), ...add];
    });

  const applyAiPreset = (name: string) => {
    const p = AI_PRESETS[name];
    if (!p) return;
    setVars((vars) => {
      const next = vars.filter((v) => v.key.trim());
      const put = (key: string, value: string) => {
        const i = next.findIndex((v) => v.key.trim().toUpperCase() === key);
        if (i >= 0) next[i] = { ...next[i], value, secret: false, hasValue: false };
        else next.push({ ...V(key), value });
      };
      put("OPENAI_BASE_URL", p.base);
      put("OPENAI_MODEL", p.model);
      if (!next.some((v) => v.key.trim().toUpperCase() === "OPENAI_API_KEY")) next.push(V("OPENAI_API_KEY"));
      return next;
    });
  };

  const fillSystemProxy = async () => {
    setError("");
    const proxy = await invoke<string | null>("system_proxy").catch(() => null);
    if (!proxy) {
      setError(t("profiles.noSystemProxy"));
      return;
    }
    setVars((vars) => {
      const next = [...vars.filter((v) => v.key.trim())];
      for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]) {
        const i = next.findIndex(
          (v) => v.key.trim().toUpperCase() === key,
        );
        // 这是在替用户填值，和他自己敲进去等价，得标成已编辑
        if (i >= 0) next[i] = { ...next[i], value: proxy, valueEdited: true };
        else next.push({ ...V(key), value: proxy, valueEdited: true });
      }
      return next;
    });
  };

  const save = () => {
    if (!draft || busy) return;
    // 同名变量后写覆盖先写，静默生效等于埋雷，先拦下来让用户改
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const p of draft)
      for (const v of p.vars) {
        const k = `${p.id}|${v.key.trim().toUpperCase()}`;
        if (!v.key.trim()) continue;
        if (seen.has(k)) dup.add(v.key.trim());
        seen.add(k);
      }
    if (dup.size) {
      setError(t("profiles.dupKeys", { keys: [...dup].join(", ") }));
      return;
    }
    void persist(draft);
  };

  const label = (p: Profile) => p.name.trim() || t("profiles.untitled");
  const patchVar = (i: number, fn: (v: ProfileVar) => ProfileVar) =>
    setVars((vars) => vars.map((x, j) => (j === i ? fn(x) : x)));

  return (
    <section className="side-page ctl" hidden={!visible}>
      <div className="sidebar-head">
        <span>{t("settings.profiles")}</span>
        <button className="sidebar-actions" disabled={busy} title={t("profiles.new")} aria-label={t("profiles.new")} onClick={addProfile}>
          <Icon name="plus" size={15} />
        </button>
      </div>
      <div className="hist-list">
        {profiles.length === 0 ? (
          <div className="git-empty">
            <p>{t("profiles.sub")}</p>
            <button onClick={addProfile}>{t("profiles.new")}</button>
          </div>
        ) : (
          profiles.map((p) => {
            const on = p.id === current?.id;
            return (
              <button
                key={p.id}
                className={"host-row" + (on ? " selected" : "")}
                aria-pressed={on}
                onClick={() => select(p.id)}
              >
                <BraceMark side="left" />
                <Icon name="key" size={15} className="host-icon" />
                <span className="host-text">
                  <span>{label(p)}</span>
                  <span className="host-sub">
                    {t("profiles.varCount", { n: p.vars.filter((v) => v.key.trim()).length })}
                  </span>
                </span>
                {p.id === activeId && <span className="use-chip">{t("profiles.inUse")}</span>}
                <BraceMark side="right" />
              </button>
            );
          })
        )}
      </div>
      {error && <div className="side-foot" role="alert">{error}</div>}
      {dirty ? (
        <div className="side-foot">
          <span>{t("common.unsaved")}</span>
          <button
            disabled={busy}
            onClick={() => {
              setDraft(null);
              setError("");
            }}
          >
            {t("common.discard")}
          </button>
        </div>
      ) : (
        <div className="side-foot">{saved ? t("profiles.saved") : t("profiles.newTabOnly")}</div>
      )}

      {visible && current && main && createPortal(
        <section className="page ctl" aria-label={t("settings.profiles")}>
          <div className="ws-bar">
            <h1>{label(current)}</h1>
            {current.id === activeId && <span className="use-chip">{t("profiles.inUse")}</span>}
            <span className="ws-gap" />
            <button className="ghost rf-danger" disabled={busy} onClick={deleteProfile}>
              {confirmId === current.id ? t("profiles.deleteConfirm") : t("profiles.delete")}
            </button>
            {/* 切换走的是磁盘上的数据，没保存的配置组还切不过去 */}
            <button
              disabled={busy || dirty}
              title={dirty ? t("common.saveFirst") : undefined}
              onClick={() => {
                setSelected(current.id);
                onSwitch(current.id === activeId ? "" : current.id);
              }}
            >
              {current.id === activeId ? t("profiles.stop") : t("profiles.use")}
            </button>
            <button className="rf-primary" disabled={!dirty || busy} onClick={save}>
              {busy ? t("profiles.saving") : t("profiles.save")}
            </button>
            <button className="sidebar-actions" title={t("settings.close")} aria-label={t("settings.close")} onClick={onClose}>
              <Icon name="x" size={14} />
            </button>
          </div>
          <div className="page-body">
            {/* 保存期间锁住：这时改的内容会被读回来的结果盖掉 */}
            <fieldset className="prof-form" disabled={busy}>
              <label className="prof-name">
                <span>{t("profiles.namePlaceholder")}</span>
                <input
                  className="fi"
                  value={current.name}
                  spellCheck={false}
                  onChange={(e) => patch((p) => ({ ...p, name: e.target.value }))}
                />
              </label>

              <section className="set-sec">
                <h2>{t("profiles.vars")}</h2>
                {current.vars.map((v, i) => (
                  <div className="prof-var" key={i}>
                    <input
                      className="fi mono"
                      value={v.key}
                      spellCheck={false}
                      placeholder={t("profiles.keyPlaceholder")}
                      aria-label={t("profiles.keyLabel")}
                      onChange={(e) => {
                        const nextKey = e.target.value;
                        patchVar(i, (x) => {
                          const renamed = x.key !== nextKey;
                          return {
                            ...x,
                            key: nextKey,
                            // 改名按「删旧建新」处理：旧密文跟着旧名字一起作废。
                            // 界面立刻显示"未设置"，valueEdited 则保证保存时真的把它清掉——
                            // 少了这一半，用户改完名再改回来，界面说没有、磁盘上却还留着
                            hasValue: x.hasValue && !renamed,
                            valueEdited: x.valueEdited || renamed,
                            // 名字看着像密钥就自动上锁，用户仍可手动切回来
                            secret: x.hasValue ? x.secret : SECRET_HINT.test(nextKey),
                          };
                        });
                      }}
                    />
                    <input
                      className="fi mono"
                      type={v.secret ? "password" : "text"}
                      value={v.value}
                      spellCheck={false}
                      autoComplete="off"
                      aria-label={t("profiles.valueOf", { key: v.key || t("profiles.keyLabel") })}
                      placeholder={
                        v.secret
                          ? v.hasValue
                            ? t("profiles.secretSet")
                            : t("profiles.secretUnset")
                          : t("profiles.valuePlaceholder")
                      }
                      onChange={(e) => {
                        const value = e.target.value;
                        patchVar(i, (x) => ({ ...x, value, valueEdited: true }));
                      }}
                    />
                    <button
                      className={"sidebar-actions" + (v.secret ? " on" : "")}
                      title={t("profiles.toggleSecret")}
                      aria-label={t("profiles.toggleSecret")}
                      aria-pressed={v.secret}
                      onClick={() => patchVar(i, (x) => ({ ...x, secret: !x.secret }))}
                    >
                      <Icon name={v.secret ? "lock" : "unlock"} size={15} />
                    </button>
                    <button
                      className="sidebar-actions"
                      title={t("profiles.removeVar")}
                      aria-label={t("profiles.removeVar")}
                      onClick={() => setVars((vars) => vars.filter((_, j) => j !== i))}
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </div>
                ))}
                <div>
                  <button onClick={() => setVars((vars) => [...vars, V("", false)])}>{t("profiles.addVar")}</button>
                </div>
              </section>

              <section className="set-sec">
                <h2>{t("profiles.templates")}</h2>
                <div className="prof-tpl-row">
                  <button onClick={() => applyTemplate("claude")}>{t("profiles.tplClaude")}</button>
                  <button onClick={() => applyTemplate("codex")}>{t("profiles.tplCodex")}</button>
                  <button onClick={() => applyTemplate("proxy")}>{t("profiles.tplProxy")}</button>
                  <button onClick={fillSystemProxy}>{t("profiles.useSystemProxy")}</button>
                  <select
                    className="fi"
                    value=""
                    title={t("profiles.aiPresetHint")}
                    aria-label={t("profiles.aiPreset")}
                    onChange={(e) => applyAiPreset(e.target.value)}
                  >
                    <option value="">{t("profiles.aiPreset")}</option>
                    <option value="openai">OpenAI</option>
                    <option value="deepseek">DeepSeek</option>
                    <option value="qwen">{t("profiles.aiQwen")}</option>
                  </select>
                </div>
              </section>

              <p className="prof-note">
                <Icon name={incoming.encryptionAvailable ? "lock" : "alert"} size={15} />
                <span>{incoming.encryptionAvailable ? t("profiles.encrypted") : t("profiles.plaintext")}</span>
              </p>
            </fieldset>
          </div>
        </section>,
        main,
      )}
    </section>
  );
}
