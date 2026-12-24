import { useState, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { DEFAULT_COMMIT_TYPES } from "./GitPanel";
import { THEMES, type Theme } from "../themes";
import { Dialog } from "./Overlay";
import Icon, { BraceMark, type IconName } from "./Icon";
import logo from "../assets/brace-logo.png";
import { useLang, LANGS } from "../i18n";
import "./controls.css";
import "./settings.css";

const REPO_URL = "https://github.com/Albert0x/Brace";

// 回看行数的可选档位。给固定档而不是让用户随便填数字：这个值没人需要精确控制，
// 而输入框还得挡住 0、负数和「一百万」这种能把内存吃光的输入
const SCROLLBACK_CHOICES = [1000, 5000, 10000, 50000];

interface StatuslineStatus {
  configured: boolean;
  occupiedByOther: boolean;
  otherCommand: string;
  nodeAvailable: boolean;
}

interface Props {
  visible: boolean;
  main: HTMLElement | null; // 设置内容挂到主区，盖住终端
  onClose: () => void;
  currentTheme: string;
  onSelectTheme: (t: Theme) => void;
  lightActive: boolean; // 当前是浅色外观，主题暂时不起作用
  bgImage: string;
  overlay: number;
  bgError: string;
  onPickBg: (dataUrl: string) => void;
  onClearBg: () => void;
  onOverlay: (v: number) => void;
  appearance: string;
  onAppearance: (a: string) => void;
  uiZoom: number;
  onUiZoom: (z: number) => void;
  showHidden: boolean;
  onShowHidden: (v: boolean) => void;
  gitDeco: boolean;
  onGitDeco: (v: boolean) => void;
  webgl: boolean;
  onWebgl: (v: boolean) => void;
  cursorBlink: boolean;
  onCursorBlink: (v: boolean) => void;
  scrollback: number;
  onScrollback: (v: number) => void;
  onShowWelcome: () => void;
  commitTypes: string;
  onCommitTypes: (v: string) => void;
  debugInput: boolean;
  onDebugInput: (v: boolean) => void;
}

function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      className={"toggle" + (on ? " on" : "")}
      onClick={() => onChange(!on)}
      aria-label={label}
      aria-pressed={on}
    >
      <span className="toggle-knob" />
    </button>
  );
}

function Row({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-row-text">
        <div className="set-row-title">{title}</div>
        {desc && <div className="set-row-desc">{desc}</div>}
      </div>
      <div className="set-row-ctrl">{children}</div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="set-sec">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

const TABS = [
  { id: "general", key: "settings.general", icon: "settings" },
  { id: "themes", key: "settings.themes", icon: "palette" },
  { id: "about", key: "settings.about", icon: "info" },
] as const satisfies readonly { id: string; key: string; icon: IconName }[];

const MODES = [
  { id: "system", key: "appearance.system" },
  { id: "light", key: "appearance.light" },
  { id: "dark", key: "appearance.dark" },
] as const;

const ZOOM_MIN = 0.7;
const ZOOM_MAX = 1.5;

// 设置页：侧栏选分类，内容在主区
export default function SettingsPanel(props: Props) {
  const { lang, setLang, t } = useLang();
  const { visible, main } = props;
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("general");
  const [checking, setChecking] = useState(false);
  const [updateStatus, setUpdateStatus] = useState<{
    type: "info" | "confirm";
    title?: string; // 不给就是「检查更新」
    message: string;
    action?: string;
    onConfirm?: () => void;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // 运行时读真实版本号，不写死；非 Tauri 环境（浏览器 dev 预览）下 invoke 会失败，留空即可
  const [appVersion, setAppVersion] = useState("");
  useEffect(() => {
    getVersion().then(setAppVersion).catch(() => {});
  }, []);
  // 输入诊断日志的大小/路径，用于在界面上显示"现在有多大、存在哪"
  const [logInfo, setLogInfo] = useState<{
    path: string;
    size: number;
    exists: boolean;
  } | null>(null);
  const refreshLogInfo = () => {
    invoke<{ path: string; size: number; exists: boolean }>("debug_log_info")
      .then(setLogInfo)
      .catch(() => {});
  };
  useEffect(() => {
    if (visible) refreshLogInfo();
  }, [visible]);

  const [slStatus, setSlStatus] = useState<StatuslineStatus | null>(null);
  const [slBusy, setSlBusy] = useState(false);
  const [slError, setSlError] = useState("");
  useEffect(() => {
    if (visible)
      invoke<StatuslineStatus>("statusline_status")
        .then(setSlStatus)
        .catch(() => {});
  }, [visible]);
  const toggleStatusline = async (on: boolean, force = false) => {
    setSlBusy(true);
    setSlError("");
    try {
      await invoke("configure_statusline", { enable: on, force });
    } catch (e) {
      setSlError(String(e));
    }
    try {
      setSlStatus(await invoke<StatuslineStatus>("statusline_status"));
    } catch {
      /* ignore */
    }
    setSlBusy(false);
  };

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => props.onPickBg(reader.result as string);
    reader.readAsDataURL(file);
    e.target.value = "";
  };

  const checkUpdate = async () => {
    if (checking) return;
    setChecking(true);
    try {
      // updater 的 reqwest 不认 Windows 系统代理，国内开 clash 系统代理
      // 会连不上 github——先读系统代理传给 check()，让检查更新能走代理
      const proxy = await invoke<string | null>("system_proxy").catch(() => null);
      const update = await check(proxy ? { proxy } : undefined);
      if (update) {
        setUpdateStatus({
          type: "confirm",
          title: t("update.found", { v: update.version }),
          message: t("update.restart") + (update.body ? "\n\n" + update.body : ""),
          onConfirm: async () => {
            let total = 0;
            let done = 0;
            setUpdateStatus({
              type: "info",
              message: t("update.downloading", { p: 0 }),
            });
            try {
              await update.downloadAndInstall((e) => {
                if (e.event === "Started")
                  total = e.data.contentLength ?? 0;
                else if (e.event === "Progress") {
                  done += e.data.chunkLength;
                  const p =
                    total > 0
                      ? Math.round((done / total) * 100)
                      : 0;
                  setUpdateStatus({
                    type: "info",
                    message: t("update.downloading", { p }),
                  });
                }
              });
              await relaunch();
            } catch (err) {
              setUpdateStatus({
                type: "info",
                message: t("update.failed", { e: String(err) }),
              });
            }
          },
        });
      } else {
        setUpdateStatus({
          type: "info",
          message: t("update.latest", { v: appVersion }),
        });
      }
    } catch (e) {
      setUpdateStatus({
        type: "info",
        message: t("update.failed", { e: String(e) }),
      });
    } finally {
      setChecking(false);
    }
  };

  // 步进后按百分比取整，免得 0.05 累加出 1.0500000000000003
  const zoomBy = (d: number) =>
    props.onUiZoom(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round((props.uiZoom + d) * 100) / 100)));

  const general = (
    <div className="set-cols">
      <div>
        <Section title={t("general.appearance")}>
          <Row title={t("general.mode")}>
            <div className="seg" role="group" aria-label={t("general.mode")}>
              {MODES.map((m) => (
                <button key={m.id} aria-pressed={props.appearance === m.id} onClick={() => props.onAppearance(m.id)}>
                  {t(m.key)}
                </button>
              ))}
            </div>
          </Row>
          <Row title={t("general.language")}>
            <div className="seg" role="group" aria-label={t("general.language")}>
              {LANGS.map((l) => (
                <button key={l.code} aria-pressed={lang === l.code} onClick={() => setLang(l.code)}>
                  {l.label}
                </button>
              ))}
            </div>
          </Row>
          <Row title={t("general.uiZoom")}>
            <div className="stepper" role="group" aria-label={t("general.uiZoom")}>
              <button aria-label={t("general.zoomOut")} disabled={props.uiZoom <= ZOOM_MIN} onClick={() => zoomBy(-0.05)}>
                <Icon name="minus" size={14} />
              </button>
              <output>{Math.round(props.uiZoom * 100)}%</output>
              <button aria-label={t("general.zoomIn")} disabled={props.uiZoom >= ZOOM_MAX} onClick={() => zoomBy(0.05)}>
                <Icon name="plus" size={14} />
              </button>
            </div>
          </Row>
        </Section>

        <Section title={t("general.explorer")}>
          <Row title={t("general.showHidden")} desc={t("general.showHiddenDesc")}>
            <Toggle label={t("general.showHidden")} on={props.showHidden} onChange={props.onShowHidden} />
          </Row>
          <Row title={t("general.gitDeco")} desc={t("general.gitDecoDesc")}>
            <Toggle label={t("general.gitDeco")} on={props.gitDeco} onChange={props.onGitDeco} />
          </Row>
        </Section>

        <Section title={t("general.git")}>
          <label className="set-field">
            <span className="set-row-title">{t("general.commitTypes")}</span>
            <span className="set-row-desc">{t("general.commitTypesDesc")}</span>
            <input
              className="fi"
              value={props.commitTypes}
              spellCheck={false}
              placeholder={DEFAULT_COMMIT_TYPES}
              onChange={(e) => props.onCommitTypes(e.target.value)}
            />
          </label>
        </Section>
      </div>

      <div>
        <Section title={t("general.terminal")}>
          <Row title={t("general.webgl")} desc={t("general.webglDesc")}>
            <Toggle label={t("general.webgl")} on={props.webgl} onChange={props.onWebgl} />
          </Row>
          <Row title={t("general.cursorBlink")} desc={t("general.cursorBlinkDesc")}>
            <Toggle label={t("general.cursorBlink")} on={props.cursorBlink} onChange={props.onCursorBlink} />
          </Row>
          <Row title={t("general.scrollback")} desc={t("general.scrollbackDesc")}>
            <select
              className="fi"
              aria-label={t("general.scrollback")}
              value={String(props.scrollback)}
              onChange={(e) => props.onScrollback(Number(e.target.value))}
            >
              {SCROLLBACK_CHOICES.map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString()}
                </option>
              ))}
            </select>
          </Row>
        </Section>

        <Section title={t("usage.title")}>
          <Row title={t("usage.enable")} desc={t("usage.enableDesc")}>
            <Toggle
              label={t("usage.enable")}
              on={!!slStatus?.configured}
              onChange={(v) => !slBusy && toggleStatusline(v)}
            />
          </Row>
          {slStatus && !slStatus.nodeAvailable && <p className="set-hint">{t("usage.noNode")}</p>}
          {slStatus?.occupiedByOther && (
            <div className="set-hint">
              <p>{t("usage.occupied", { cmd: slStatus.otherCommand })}</p>
              <button
                onClick={() =>
                  setUpdateStatus({
                    type: "confirm",
                    title: t("usage.takeoverTitle"),
                    message: t("usage.takeoverConfirm"),
                    action: t("usage.takeover"),
                    onConfirm: () => toggleStatusline(true, true),
                  })
                }
              >
                {t("usage.takeover")}
              </button>
            </div>
          )}
          {slError && <p className="set-hint" role="alert">{slError}</p>}
        </Section>
      </div>
    </div>
  );

  const themes = (
    <>
      {props.lightActive && <p className="set-hint">{t("themes.darkOnly")}</p>}
      <div className="theme-grid">
        {THEMES.map((th) => {
          const on = th.id === props.currentTheme;
          return (
            <button
              key={th.id}
              className={"theme-card plain" + (on ? " selected" : "")}
              aria-label={th.name}
              aria-pressed={on}
              onClick={() => props.onSelectTheme(th)}
            >
              {/* 用主题自己的颜色画一小块终端，比三个色条更能看出选了之后的样子 */}
              <span className="theme-sample" style={{ background: th.ui.base, color: th.terminal.foreground }}>
                <span><b style={{ color: th.ui.accent }}>&gt;</b> pnpm test</span>
                <span style={{ color: th.ui.dim }}>✓ 13 passed</span>
                <span><b style={{ color: th.ui.accent }}>&gt;</b> <i style={{ background: th.terminal.cursor }} /></span>
              </span>
              <span className="theme-name">
                {on && <BraceMark side="left" />}
                {th.name}
                {on && <BraceMark side="right" />}
              </span>
            </button>
          );
        })}
      </div>

      <div className="bg-block">
        <div className="bg-preview" style={{ backgroundImage: props.bgImage ? `url(${props.bgImage})` : "none" }}>
          <div style={{ opacity: props.bgImage ? props.overlay : 1 }} />
          <code>&gt; git status</code>
        </div>
        <div>
          <h2>{t("themes.background")}</h2>
          <p>{t("themes.backgroundDesc")}</p>
          <div className="set-btns">
            <button onClick={() => fileRef.current?.click()}>{t("themes.pickImage")}</button>
            {props.bgImage && <button onClick={props.onClearBg}>{t("themes.clear")}</button>}
          </div>
          <input ref={fileRef} type="file" accept="image/*" hidden onChange={onFile} />
          {props.bgError && <p role="alert">{props.bgError}</p>}
          {props.bgImage && (
            <label className="bg-slider">
              <span>{t("themes.overlay")}</span>
              <input
                type="range"
                min={0.2}
                max={0.95}
                step={0.05}
                value={props.overlay}
                onChange={(e) => props.onOverlay(Number(e.target.value))}
              />
              <output>{Math.round(props.overlay * 100)}%</output>
            </label>
          )}
        </div>
      </div>
    </>
  );

  const about = (
    <div className="set-about">
      <div className="about-head">
        <img src={logo} alt="" />
        <div>
          <div className="about-name">Brace {appVersion}</div>
          <p>{t("about.tagline")}</p>
        </div>
        <button className="rf-primary" disabled={checking} onClick={checkUpdate}>
          {checking ? t("about.checking") : t("about.checkUpdate")}
        </button>
      </div>

      <dl className="about-rows">
        <dt>{t("about.build")}</dt>
        <dd>Windows · x86_64</dd>
        <dt>{t("about.license")}</dt>
        <dd>MIT</dd>
        <dt>{t("about.bundleId")}</dt>
        <dd>com.brace.dev</dd>
        <dt>{t("about.source")}</dt>
        <dd>github.com/Albert0x/Brace</dd>
      </dl>
      <div className="set-btns">
        <button onClick={() => openUrl(REPO_URL).catch(console.error)}>{t("about.viewGithub")}</button>
        <button onClick={() => openUrl(`${REPO_URL}/issues`).catch(console.error)}>{t("about.reportIssue")}</button>
        <button onClick={props.onShowWelcome}>{t("about.showWelcome")}</button>
      </div>

      <Section title={t("debug.title")}>
        <Row title={t("debug.enable")} desc={t("debug.enableDesc")}>
          <Toggle
            label={t("debug.enable")}
            on={props.debugInput}
            onChange={(v) => {
              props.onDebugInput(v);
              // 刚打开时文件还不存在，稍后再查一次才能显示出大小
              setTimeout(refreshLogInfo, 300);
            }}
          />
        </Row>
        <p className={"set-warn" + (props.debugInput ? " on" : "")}>
          <Icon name="alert" size={16} />
          <span>{t("debug.warning")}</span>
        </p>
        {logInfo?.exists && (
          <div className="debug-log">
            <span className="debug-log-path" title={logInfo.path}>
              {/* 容器是 rtl（让省略号落在开头），路径本身要按 ltr 排，否则盘符和斜杠会错位 */}
              <bdi>{logInfo.path}</bdi>
            </span>
            <span>{Math.max(1, Math.round(logInfo.size / 1024))} KB</span>
            <button onClick={() => revealItemInDir(logInfo.path).catch(console.error)}>{t("debug.reveal")}</button>
            <button onClick={() => invoke("clear_debug_log").then(refreshLogInfo).catch(console.error)}>
              {t("debug.clear")}
            </button>
          </div>
        )}
      </Section>
    </div>
  );

  const title = t(TABS.find((x) => x.id === tab)!.key);

  return (
    <section className="side-page ctl" hidden={!visible}>
      <div className="sidebar-head">
        <span>{t("rail.settings")}</span>
      </div>
      <div className="hist-list">
        {TABS.map((tb) => (
          <button
            key={tb.id}
            className={"host-row set-nav" + (tab === tb.id ? " selected" : "")}
            aria-pressed={tab === tb.id}
            onClick={() => setTab(tb.id)}
          >
            <BraceMark side="left" />
            <Icon name={tb.icon} size={16} className="host-icon" />
            <span className="host-text">{t(tb.key)}</span>
            <BraceMark side="right" />
          </button>
        ))}
      </div>

      {visible && main && createPortal(
        // key 让换分类时滚动位置回到顶部
        <section className="page ctl" aria-label={title} key={tab}>
          <div className="page-body set-body">
            <header>
              <h1>{title}</h1>
              <button className="sidebar-actions" title={t("settings.close")} aria-label={t("settings.close")} onClick={props.onClose}>
                <Icon name="x" size={16} />
              </button>
            </header>
            {tab === "general" ? general : tab === "themes" ? themes : about}
          </div>
        </section>,
        main,
      )}

      {visible && updateStatus && (
        <Dialog
          title={updateStatus.title ?? t("update.title")}
          icon={updateStatus.action ? "alert" : "download"}
          role="alertdialog"
          onClose={() => setUpdateStatus(null)}
          actions={
            <>
              {updateStatus.type === "confirm" && (
                <button onClick={() => setUpdateStatus(null)}>{t("update.cancel")}</button>
              )}
              <button
                className="rf-primary"
                data-autofocus
                onClick={() => {
                  const confirm = updateStatus.onConfirm;
                  setUpdateStatus(null);
                  confirm?.();
                }}
              >
                {updateStatus.type === "confirm" ? (updateStatus.action ?? t("update.confirm")) : t("update.ok")}
              </button>
            </>
          }
        >
          <p>{updateStatus.message}</p>
        </Dialog>
      )}
    </section>
  );
}
