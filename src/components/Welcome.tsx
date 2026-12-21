import { useEffect } from "react";
import { useT } from "../i18n";
import Icon, { Kbd, type IconName } from "./Icon";
import logo from "../assets/brace-logo.png";

export interface WelcomeActions {
  onNewTab: () => void;
  onAi: () => void;
  onHistory: () => void;
  onSsh: () => void;
}

// 快捷键一览。首启弹一次（可在设置 → 关于里重开），没有标签时也拿它当空状态。
// 每一行都能点：看到「AI 起草」就能直接试，不用先记住快捷键
function ShortcutList({ onNewTab, onAi, onHistory, onSsh, after }: WelcomeActions & { after?: () => void }) {
  const t = useT();
  const rows: { icon: IconName; label: string; desc: string; keys?: string; run: () => void }[] = [
    { icon: "terminal", label: t("welcome.newTab"), desc: t("welcome.newTabDesc"), keys: "Ctrl+T", run: onNewTab },
    { icon: "sparkles", label: t("welcome.ai"), desc: t("welcome.aiDesc"), keys: "Ctrl+Shift+K", run: onAi },
    { icon: "history", label: t("welcome.history"), desc: t("welcome.historyDesc"), keys: "Ctrl+Shift+H", run: onHistory },
    { icon: "server", label: t("welcome.ssh"), desc: t("welcome.sshDesc"), run: onSsh },
  ];
  return (
    <div className="welcome-list">
      {rows.map((r) => (
        <button
          key={r.label}
          className="welcome-row"
          onClick={() => {
            after?.();
            r.run();
          }}
        >
          <span className="welcome-row-icon">
            <Icon name={r.icon} size={16} />
          </span>
          <span className="welcome-row-text">
            <span className="welcome-row-label">{r.label}</span>
            <span className="welcome-row-desc">{r.desc}</span>
          </span>
          {r.keys ? <Kbd keys={r.keys} /> : <Icon name="arrowRight" size={14} className="welcome-row-go" />}
        </button>
      ))}
    </div>
  );
}

function Hero() {
  const t = useT();
  return (
    <div className="welcome-hero">
      <img className="welcome-logo" src={logo} alt="" />
      <div>
        <div className="welcome-title">{t("welcome.title")}</div>
        <div className="welcome-sub">{t("welcome.sub")}</div>
      </div>
    </div>
  );
}

// 没有标签时主区的空状态
export function EmptyState(props: WelcomeActions) {
  return (
    <div className="welcome-empty">
      <div className="welcome-card">
        <Hero />
        <ShortcutList {...props} />
      </div>
    </div>
  );
}

// 首启引导弹窗
export default function Welcome(props: WelcomeActions & { onClose: () => void }) {
  const t = useT();
  const { onClose } = props;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="git-overlay" onClick={onClose}>
      <div className="welcome-card welcome-modal" onClick={(e) => e.stopPropagation()}>
        <Hero />
        <ShortcutList {...props} after={onClose} />
        <div className="welcome-usage">
          <Icon name="zap" size={14} />
          <span>{t("welcome.usage")}</span>
        </div>
        <div className="welcome-foot">
          <span>{t("welcome.reopen")}</span>
          <button className="git-btn primary" onClick={onClose} autoFocus>
            {t("welcome.start")}
          </button>
        </div>
      </div>
    </div>
  );
}
