import { useT } from "../i18n";
import EnvChip from "./EnvChip";
import ProfileBalance from "./ProfileBalance";
import Icon, { BraceMark } from "./Icon";
import { Menu, MenuItem } from "./Overlay";
import type { DbInfo } from "../hooks/useDatabases";
import type { GitStatus } from "./FileTree";
import type { useProfiles } from "../hooks/useProfiles";
import type { useUsage } from "../hooks/useUsage";

// 重置倒计时：4h 7m / 35m / 2d 3h / ✓
function fmtCountdown(resetMs: number): string {
  const diff = resetMs - Date.now();
  if (diff <= 0) return "✓";
  const h = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// 1234567 → "1.2M"；45678 → "46K"
function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return Math.round(n / 1_000) + "K";
  return String(n);
}

const CELLS = 10;

// 单条用量计：标签 + 分段刻度 + % + 可选重置倒计时
function UsageMeter({
  label,
  pct,
  reset,
}: {
  label: string;
  pct: number;
  reset?: number;
}) {
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  const level = p >= 90 ? " hi" : p >= 70 ? " mid" : "";
  // 只要用了一点就至少亮一格，别让 3% 看起来像没用过
  const lit = p > 0 ? Math.max(1, Math.round((p / 100) * CELLS)) : 0;
  return (
    <span className={"usage-meter" + level}>
      <span className="usage-label">{label}</span>
      <span className="usage-bar">
        {Array.from({ length: CELLS }, (_, i) => (
          <i key={i} className={i < lit ? "on" : ""} />
        ))}
      </span>
      <span className="usage-pct">{p}%</span>
      {reset != null && reset > 0 && (
        <span className="usage-reset">{fmtCountdown(reset)}</span>
      )}
    </span>
  );
}

// 底部状态栏。profiles / usage 直接收 hook 的整个返回值——它们本来就是一整块
// 内聚状态，拆成十几个 props 只会让调用处更长
export default function StatusBar({
  remote,
  remoteName,
  remoteEnv,
  db,
  gitStatus,
  onOpenGit,
  profiles,
  usage: usageState,
  fontSize,
  tabCount,
  themeName,
  osVersion,
}: {
  // 远程会话：git 状态和配置组说的都是本地的事，摆在那里只会误导
  remote: boolean;
  remoteName: string;
  remoteEnv: string;
  db: DbInfo | null | undefined; // undefined 表示当前不是数据库标签，null 是还没连上
  gitStatus: GitStatus | null;
  onOpenGit: () => void;
  profiles: ReturnType<typeof useProfiles>;
  usage: ReturnType<typeof useUsage>;
  fontSize: number;
  tabCount: number;
  themeName: string;
  osVersion: string;
}) {
  const t = useT();
  const { store, active, switchTo, menuOpen, setMenuOpen } = profiles;
  const { usage, showPrompt, enableUsage, dismissPrompt } = usageState;

  return (
    <footer className="statusbar">
      <div className="status-left">
        {remote && (
          <span className="status-remote">
            <Icon name={db === undefined ? "server" : "database"} size={12} />
            {remoteName}
            <EnvChip env={remoteEnv} />
            {db && <span className="status-extra">{db.schema}</span>}
          </span>
        )}
        {!remote && (
        <span
          className={"status-git" + (gitStatus?.isRepo ? " clickable" : "")}
          onClick={() => gitStatus?.isRepo && onOpenGit()}
          title={gitStatus?.isRepo ? t("git.title") : ""}
        >
          <Icon name="gitBranch" size={12} />
          {gitStatus?.branch || "—"}
          {gitStatus && gitStatus.changedCount > 0 && (
            <span className="status-git-count">±{gitStatus.changedCount}</span>
          )}
        </span>
        )}

        {/* 一个配置组都没有时不显示，免得状态栏挂个没用的图标。
            远程会话也不显示：注入的环境变量给的是本地 ssh 客户端，不是远端 shell */}
        {!remote && store.profiles.length > 0 && (
          <span className="status-profile-wrap">
            <button
              className="status-profile clickable"
              title={t("status.profile")}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <Icon name="key" size={12} />
              {/* 没起名的生效配置组显示「未命名」，别和「关闭」混淆 */}
              {active ? active.name.trim() || t("profiles.untitled") : t("profiles.none")}
            </button>
            {menuOpen && (
              <Menu label={t("settings.profiles")} className="profile-menu" onClose={() => setMenuOpen(false)}>
                <div className="menu-note">{t("profiles.newTabOnly")}</div>
                <MenuItem checked={store.activeId === ""} hint={t("profiles.noneDesc")} onSelect={() => switchTo("")}>
                  {t("profiles.none")}
                </MenuItem>
                {store.profiles.map((p) => (
                  <MenuItem
                    key={p.id}
                    icon="key"
                    checked={p.id === store.activeId}
                    hint={t("profiles.varCount", { n: p.vars.length })}
                    onSelect={() => switchTo(p.id)}
                  >
                    {p.name.trim() || t("profiles.untitled")}
                  </MenuItem>
                ))}
              </Menu>
            )}
          </span>
        )}

        {!remote && active?.deepseekBalance && <ProfileBalance key={active.id} profile={active} />}
        {usage && usage.agent && usage.hasData && (
          <div className="usage">
            <BraceMark side="left" />
            {usage.model && <span className="usage-model">{usage.model}</span>}
            {/* 读不到就不画。画一个 0% 出来等于告诉用户「上下文还没开始用」，
                而事实是我们根本不知道 */}
            {usage.hasContext ? (
              <UsageMeter label={t("usage.context")} pct={usage.contextPct} />
            ) : (
              <span className="usage-unavailable" title={t("usage.contextUnavailable")}>
                {t("usage.context")} —
              </span>
            )}
            {usage.agent === "claude" && usage.hasRateLimits && (
              <>
                <UsageMeter
                  label={t("usage.win5h")}
                  pct={usage.fiveHourPct}
                  reset={usage.fiveHourResetMs}
                />
                <UsageMeter
                  label={t("usage.win7d")}
                  pct={usage.sevenDayPct}
                  reset={usage.sevenDayResetMs}
                />
              </>
            )}
            {usage.agent === "codex" && usage.codexTotalTokens > 0 && (
              <span className="usage-win">
                {fmtTokens(usage.codexTotalTokens)} tok
              </span>
            )}
            <BraceMark side="right" />
          </div>
        )}

        {showPrompt && (
          <div className="usage-prompt">
            <Icon name="zap" size={12} />
            <span>{t("usage.prompt")}</span>
            <button className="usage-prompt-btn" onClick={enableUsage}>
              {t("usage.promptEnable")}
            </button>
            <button
              className="usage-prompt-x"
              onClick={dismissPrompt}
              title={t("usage.promptDismiss")}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        )}
      </div>

      <div className="status-right">
        {db && <span>{db.version}</span>}
        {db && db.timeZone && <span className="status-extra">{db.timeZone}</span>}
        {db === undefined && <span>{fontSize}px</span>}
        <span>{t("status.terminals", { n: tabCount })}</span>
        <span className="status-extra">{themeName}</span>
        <span>UTF-8</span>
        {osVersion && <span className="status-extra">{osVersion}</span>}
      </div>
    </footer>
  );
}
