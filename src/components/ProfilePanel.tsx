import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../i18n";
import {
  loadProfiles,
  saveProfiles,
  EMPTY_STORE,
  type Profile,
  type ProfileStore,
  type ProfileVar,
} from "../hooks/useProfiles";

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

// 环境变量配置组编辑面板（挂在设置面板的一个 tab 里）。
// 自己负责 load/save，改完通过 onChanged 通知外面刷新状态栏那颗徽标
export default function ProfilePanel({ onChanged }: { onChanged: () => void }) {
  const t = useT();
  const [store, setStore] = useState<ProfileStore>(EMPTY_STORE);
  const [selected, setSelected] = useState("");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    loadProfiles().then((s) => {
      setStore(s);
      setSelected(s.activeId || s.profiles[0]?.id || "");
    });
  }, []);

  // 切到别的配置组时把"确认删除"状态收回来，否则手一快就删错组了
  useEffect(() => setConfirmDelete(false), [selected]);

  const current = store.profiles.find((p) => p.id === selected) ?? null;

  const patch = (fn: (p: Profile) => Profile) => {
    setStore((s) => ({
      ...s,
      profiles: s.profiles.map((p) => (p.id === selected ? fn(p) : p)),
    }));
    setDirty(true);
    setNotice("");
  };

  const setVars = (fn: (vars: ProfileVar[]) => ProfileVar[]) =>
    patch((p) => ({ ...p, vars: fn(p.vars) }));

  const addProfile = () => {
    const id = crypto.randomUUID();
    setStore((s) => ({
      ...s,
      profiles: [...s.profiles, { id, name: "", vars: [V("")] }],
    }));
    setSelected(id);
    setDirty(true);
    setNotice("");
  };

  // 删除做成两段式（点一次问、再点才删），不用 window.confirm——
  // 那是个原生阻塞弹窗，跟面板其它交互的观感也对不上
  const deleteProfile = () => {
    if (!current) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setConfirmDelete(false);
    const next = store.profiles.filter((p) => p.id !== selected);
    // 删掉的正好是当前生效的那个，顺手把 activeId 也摘掉，别留个指向空气的 id
    const nextStore: ProfileStore = {
      ...store,
      profiles: next,
      activeId: store.activeId === selected ? "" : store.activeId,
    };
    setStore(nextStore);
    setSelected(next[0]?.id ?? "");
    // 删除直接落盘，不留在 dirty 状态里等用户再点一次保存
    setBusy(true);
    saveProfiles(nextStore)
      .then(() => {
        setDirty(false);
        setNotice(t("profiles.saved"));
        onChanged();
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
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
    if (!dirty || busy) return;
    // 同名变量后写覆盖先写，静默生效等于埋雷，先拦下来让用户改
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const p of store.profiles)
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
    setBusy(true);
    setError("");
    saveProfiles(store)
      .then(() => loadProfiles()) // 重新拉一次，让 secret 的 hasValue 反映真实落盘状态
      .then((s) => {
        setStore(s);
        setDirty(false);
        setNotice(t("profiles.saved"));
        onChanged();
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <>
      <h2 className="settings-h2">{t("settings.profiles")}</h2>
      <p className="settings-sub">{t("profiles.sub")}</p>
      <p className="settings-hint">{t("profiles.newTabOnly")}</p>
      <p className="settings-hint">
        {store.encryptionAvailable
          ? t("profiles.encrypted")
          : t("profiles.plaintext")}
      </p>

      <div className="settings-section-title">{t("profiles.list")}</div>
      <div className="prof-chips">
        {store.profiles.map((p) => (
          <button
            key={p.id}
            className={"prof-chip" + (p.id === selected ? " selected" : "")}
            onClick={() => setSelected(p.id)}
          >
            {p.name.trim() || t("profiles.untitled")}
            {p.id === store.activeId && <span className="prof-chip-dot" />}
          </button>
        ))}
        <button className="prof-chip prof-chip-add" onClick={addProfile}>
          ＋ {t("profiles.new")}
        </button>
      </div>

      {!current ? (
        <p className="settings-hint">{t("profiles.empty")}</p>
      ) : (
        <>
          <input
            className="prof-name"
            value={current.name}
            spellCheck={false}
            placeholder={t("profiles.namePlaceholder")}
            onChange={(e) => patch((p) => ({ ...p, name: e.target.value }))}
          />

          <div className="settings-section-title">{t("profiles.templates")}</div>
          <div className="prof-tpl-row">
            <button className="prof-btn" onClick={() => applyTemplate("claude")}>
              {t("profiles.tplClaude")}
            </button>
            <button className="prof-btn" onClick={() => applyTemplate("codex")}>
              {t("profiles.tplCodex")}
            </button>
            <button className="prof-btn" onClick={() => applyTemplate("proxy")}>
              {t("profiles.tplProxy")}
            </button>
            <button className="prof-btn" onClick={fillSystemProxy}>
              {t("profiles.useSystemProxy")}
            </button>
            <select
              className="prof-btn"
              value=""
              title={t("profiles.aiPresetHint")}
              onChange={(e) => applyAiPreset(e.target.value)}
            >
              <option value="">{t("profiles.aiPreset")}</option>
              <option value="openai">OpenAI</option>
              <option value="deepseek">DeepSeek</option>
              <option value="qwen">{t("profiles.aiQwen")}</option>
            </select>
          </div>

          <div className="settings-section-title">{t("profiles.vars")}</div>
          <div className="prof-vars">
            {current.vars.map((v, i) => (
              <div className="prof-var" key={i}>
                <input
                  className="prof-key"
                  value={v.key}
                  spellCheck={false}
                  placeholder={t("profiles.keyPlaceholder")}
                  onChange={(e) => {
                    const nextKey = e.target.value;
                    setVars((vars) =>
                      vars.map((x, j) => {
                        if (j !== i) return x;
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
                          secret: x.hasValue
                            ? x.secret
                            : SECRET_HINT.test(nextKey),
                        };
                      }),
                    );
                  }}
                />
                <input
                  className="prof-value"
                  type={v.secret ? "password" : "text"}
                  value={v.value}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={
                    v.secret
                      ? v.hasValue
                        ? t("profiles.secretSet")
                        : t("profiles.secretUnset")
                      : t("profiles.valuePlaceholder")
                  }
                  onChange={(e) =>
                    setVars((vars) =>
                      vars.map((x, j) =>
                        j === i
                          ? { ...x, value: e.target.value, valueEdited: true }
                          : x,
                      ),
                    )
                  }
                />
                <button
                  className={"prof-lock" + (v.secret ? " on" : "")}
                  title={t("profiles.toggleSecret")}
                  onClick={() =>
                    setVars((vars) =>
                      vars.map((x, j) =>
                        j === i ? { ...x, secret: !x.secret } : x,
                      ),
                    )
                  }
                >
                  {v.secret ? "🔒" : "🔓"}
                </button>
                <button
                  className="prof-del"
                  title={t("profiles.removeVar")}
                  onClick={() =>
                    setVars((vars) => vars.filter((_, j) => j !== i))
                  }
                >
                  ×
                </button>
              </div>
            ))}
          </div>
          <button
            className="prof-btn"
            onClick={() => setVars((vars) => [...vars, V("", false)])}
          >
            ＋ {t("profiles.addVar")}
          </button>

          {error && <p className="prof-error">{error}</p>}
          {notice && !dirty && <p className="prof-ok">{notice}</p>}

          <div className="prof-actions">
            <button className="prof-btn prof-btn-danger" onClick={deleteProfile}>
              {confirmDelete ? t("profiles.deleteConfirm") : t("profiles.delete")}
            </button>
            <button
              className="prof-btn primary"
              disabled={!dirty || busy}
              onClick={save}
            >
              {busy ? t("profiles.saving") : t("profiles.save")}
            </button>
          </div>
        </>
      )}
    </>
  );
}
