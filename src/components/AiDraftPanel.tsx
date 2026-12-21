import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../i18n";
import { destinationHost, draftShell, type Draft } from "./aiDraft";
import Icon, { Kbd } from "./Icon";

interface Props {
  shellType: string | undefined;
  // 插入到当前终端，不执行。返回 false 表示没能安全插入（已改为复制到剪贴板）
  onInsert: (command: string) => Promise<boolean>;
  onClose: () => void;
  // 没配置时「打开配置组」：直接把用户带到要填的地方，而不是只告诉他变量名
  onSetup: () => void;
}

// 一句话 → 一条命令草稿 → 用户检查（可改）后插入提示符，回车由用户自己按。
// 只发送输入框里的文字和 shell 类型；不读终端内容、不发 cwd，模型输出不进执行通道
export default function AiDraftPanel({ shellType, onInsert, onClose, onSetup }: Props) {
  const t = useT();
  const [dest, setDest] = useState<[string, string] | null>(null);
  const [setupError, setSetupError] = useState(false);
  const [prompt, setPrompt] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [command, setCommand] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const cmdRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    invoke<[string, string]>("ai_destination")
      .then(setDest)
      .catch(() => setSetupError(true));
    inputRef.current?.focus();
  }, []);

  const ask = async () => {
    if (!dest || busy || !prompt.trim()) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const d = await invoke<Draft>("ai_draft_command", {
        url: dest[0],
        model: dest[1],
        shell: draftShell(shellType),
        prompt,
      });
      setDraft(d);
      setCommand(d.command);
      // 有命令就把焦点交给命令框：再按一次 Enter 就是插入
      if (d.command) setTimeout(() => cmdRef.current?.focus());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const insert = async () => {
    const c = command.trim();
    if (!c) return;
    if (await onInsert(c)) onClose();
    else setNotice(t("history.copiedMultiline"));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div className="git-overlay" onClick={onClose}>
      <div className="git-panel hist-panel ai-panel" onClick={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="git-head">
          <span className="git-title ai-title">
            <Icon name="sparkles" size={16} />
            {t("ai.title")}
          </span>
          <button className="git-x" onClick={onClose} title={t("git.close")}>
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="ai-body">
          <label className="ai-label">{t("ai.describe")}</label>
          <div className="ai-ask">
            <input
              ref={inputRef}
              className="ai-input"
              value={prompt}
              maxLength={2000}
              disabled={setupError}
              placeholder={t("ai.placeholder")}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  ask();
                }
              }}
            />
            <button
              className={"git-btn" + (prompt.trim() && dest ? " primary" : "")}
              disabled={!dest || busy || !prompt.trim()}
              onClick={ask}
            >
              {busy ? t("ai.asking") : t("ai.ask")}
            </button>
          </div>

          {setupError ? (
            <div className="ai-setup">
              <Icon name="key" size={16} className="ai-setup-icon" />
              <div className="ai-setup-text">
                <div className="ai-setup-title">{t("ai.setupTitle")}</div>
                <div>{t("ai.setup")}</div>
              </div>
              <button className="git-btn" onClick={onSetup}>
                {t("ai.openProfiles")}
              </button>
            </div>
          ) : (
            dest && (
              <div className="ai-dest" title={dest[0]}>
                {t("ai.destination", { model: dest[1], host: destinationHost(dest[0]) })}
              </div>
            )
          )}
          {error && <div className="ai-msg ai-error">{error}</div>}
          {notice && <div className="ai-msg">{notice}</div>}

          {draft && (
            <div className="ai-result">
              <label className="ai-label">{t("ai.result")}</label>
              {draft.command ? (
                <>
                  {draft.risky && (
                    <div className="ai-risky">
                      <Icon name="alert" size={14} />
                      <span>{t("ai.risky")}</span>
                    </div>
                  )}
                  <textarea
                    ref={cmdRef}
                    className={"ai-cmd" + (draft.risky ? " risky" : "")}
                    value={command}
                    spellCheck={false}
                    rows={Math.min(6, command.split("\n").length + 1)}
                    onChange={(e) => setCommand(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        insert();
                      }
                    }}
                  />
                </>
              ) : (
                <div className="git-empty">{t("ai.noCommand")}</div>
              )}
              {draft.explanation && <div className="ai-explain">{draft.explanation}</div>}
            </div>
          )}
        </div>

        <div className="hist-foot ai-foot">
          <span className="ai-keys">
            <Kbd keys="Enter" /> {t("ai.hintDraft")}
            <Kbd keys="Enter" /> {t("ai.hintInsert")}
            <Kbd keys="Esc" /> {t("ai.hintClose")}
          </span>
          <button className="git-btn primary" disabled={!command.trim()} onClick={insert}>
            {t("ai.insert")}
          </button>
        </div>
      </div>
    </div>
  );
}
