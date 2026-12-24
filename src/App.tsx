import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import type { SearchAddon } from "@xterm/addon-search";
import TerminalView from "./components/TerminalView";
import RemoteWorkspace from "./components/RemoteWorkspace";
import FileTree from "./components/FileTree";
import PreviewPanel from "./components/PreviewPanel";
import GitPanel from "./components/GitPanel";
import ProfilePanel from "./components/ProfilePanel";
import SettingsPanel from "./components/SettingsPanel";
import {
  DEFAULT_COMMIT_TYPES,
  parseCommitTypes,
} from "./components/GitPanel";
import StatusBar from "./components/StatusBar";
import HistoryPanel from "./components/HistoryPanel";
import SshPanel from "./components/SshPanel";
import DbPanel from "./components/DbPanel";
import DbWorkspace from "./components/DbWorkspace";
import AiDraftPanel from "./components/AiDraftPanel";
import Icon, { Kbd } from "./components/Icon";
import { ConfirmHost, Menu, MenuItem, MenuSep } from "./components/Overlay";
import { askConfirm } from "./components/confirm";
import Rail, { type RailKey } from "./components/Rail";
import logo from "./assets/brace-logo.png";
import Welcome, { EmptyState } from "./components/Welcome";
import { useTabs, isRemoteTab, type Tab } from "./hooks/useTabs";
import { dbLabel, useDatabases, type DbConnection, type DbInfo } from "./hooks/useDatabases";
import { useSshSessions, sshLabel } from "./hooks/useSshSessions";
import { useUsage } from "./hooks/useUsage";
import { useGitStatus } from "./hooks/useGitStatus";
import { useProfiles } from "./hooks/useProfiles";
import { useAppearance } from "./hooks/useAppearance";
import {
  usePersistedBool,
  usePersistedNumber,
  usePersistedString,
} from "./hooks/usePersisted";
import { LangContext, createT, type Lang } from "./i18n";
import "./App.css";

// 搜索命中的配色。xterm 这里只收 #RRGGBB（不支持 alpha），所以用压暗的底色配描边
// 来保证深浅主题下都看得见；当前命中项用亮一档的颜色和其余结果区分开。
// 没有这组配置，findNext 只会把匹配项「选中」——而此时焦点在搜索框里，
// 终端处于失焦状态，选中色淡到几乎看不出来，用户的感受就是「搜索没生效」
const SEARCH_DECORATIONS = {
  matchBackground: "#5c4a1f",
  matchBorder: "#8a7434",
  matchOverviewRuler: "#c9a227",
  activeMatchBackground: "#b58900",
  activeMatchBorder: "#ffd75f",
  activeMatchColorOverviewRuler: "#ffd75f",
};

type SideView = RailKey;

interface ShellInfo {
  id: string;
  name: string;
  path: string;
  shell_type: string;
}

function App() {
  // 纯浏览器（README 里说的 pnpm dev frontend-only）没有 __TAURI_INTERNALS__，
  // getCurrentWindow() 会直接抛错崩掉，得先判断环境
  const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
  const appWindow = isTauri ? getCurrentWindow() : null;
  const shortcutMod = "Ctrl+";

  // 语言（默认英文）
  const [langRaw, setLang] = usePersistedString("ht-lang", "en");
  const lang = langRaw as Lang;
  const t = useMemo(() => createT(lang), [lang]);

  // ---- 环境探测 ----
  const [shells, setShells] = useState<ShellInfo[]>([]);
  const [shellMenu, setShellMenu] = useState(false);
  const [osVersion, setOsVersion] = useState("");
  const [homeCwd, setHomeCwd] = useState("");
  useEffect(() => {
    invoke<ShellInfo[]>("detect_shells").then(setShells).catch(() => {});
    // 状态栏显示的真实系统版本（别再假装每个人都是 Win11）
    invoke<string>("os_version").then(setOsVersion).catch(() => {});
    invoke<string>("home_dir").then(setHomeCwd).catch(() => {});
  }, []);
  const defaultShell =
    shells.find((s) => s.id === "powershell") ??
    shells.find((s) => s.id === "default") ??
    shells.find((s) => s.id === "zsh") ??
    shells.find((s) => s.id === "bash") ??
    shells[0];

  // ---- 各领域状态，逐个交给专门的 hook ----
  const {
    tabs,
    activeId,
    setActiveId,
    addTab: openTab,
    removeTab,
    switchTab,
    cwdMap,
    handleCwd,
    activeCwd,
    exitedMap,
    markExited,
    clearExited,
  } = useTabs(homeCwd);

  const {
    theme,
    setTheme,
    effectiveTheme,
    appearance,
    setAppearance,
    uiZoom,
    setUiZoom,
    fontSize,
    setFontSize,
    bgImage,
    pickBg,
    bgError,
    overlay,
    setOverlay,
  } = useAppearance();

  // 提交类型列表可自定义：默认是 Conventional Commits 通用集，
  // 团队有自己一套词表的直接改这里，不用改代码
  const [commitTypesRaw, setCommitTypesRaw] = usePersistedString(
    "ht-commit-types",
    DEFAULT_COMMIT_TYPES,
  );
  const commitTypes = useMemo(
    () => parseCommitTypes(commitTypesRaw),
    [commitTypesRaw],
  );

  // 输入诊断开关。持久化是有意的：用户重启 Brace 复现问题时不该又被关掉
  const [debugInput, setDebugInput] = usePersistedBool("ht-debug-input", false);

  const [showHidden, setShowHidden] = usePersistedBool("ht-hidden", false);
  const [gitDeco, setGitDeco] = usePersistedBool("ht-gitdeco", false);
  const [webgl, setWebgl] = usePersistedBool("ht-webgl", true);
  const [cursorBlink, setCursorBlink] = usePersistedBool("ht-cursor", true);
  // 回看行数。xterm 默认只有 1000 行，跑一次 pnpm build 或 cargo build
  // 就把之前的上文全冲掉了——而那通常正是你想往回翻的东西
  const [scrollback, setScrollback] = usePersistedNumber("ht-scrollback", 5000);
  // 侧边栏宽度。以前写死 220px，而文件树是主打功能之一——
  // 稍微深一点的路径就全是省略号，只能靠 title 悬浮才知道是什么
  const [sidebarWidth, setSidebarWidth] = usePersistedNumber("ht-sidebar", 220);

  const [sidebarOpen, setSidebarOpen] = usePersistedBool("ht-sidebar-open", true);
  // 侧栏显示哪一页。历史和提交比文件树需要更宽，宽度分开记
  const [sideView, setSideView] = useState<SideView>("files");
  const [wideWidth, setWideWidth] = usePersistedNumber("ht-sidebar-wide", 380);
  // 收起/展开侧栏同样不会触发 window 的 resize，得等布局落定后补一次让 xterm 重排
  useEffect(() => {
    window.dispatchEvent(new Event("resize"));
  }, [sidebarOpen, sideView]);

  // 拖拽改宽度。松手后补发一次 resize，让 xterm 按新的可用宽度重新排版——
  // 拖侧边栏不会触发 window 的 resize 事件，不补这一下终端会一直按旧列数渲染
  const startSidebarDrag = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const [startWidth, setWidth] =
      wideSide ? [wideWidth, setWideWidth] : [sidebarWidth, setSidebarWidth];
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    // 拖动中别把界面文字一路选蓝
    document.body.style.userSelect = "none";

    const onMove = (ev: MouseEvent) => {
      // 夹在合理区间：太窄连图标都放不下，太宽终端就没地方了
      const next = Math.max(140, Math.min(520, startWidth + ev.clientX - startX));
      setWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
      window.dispatchEvent(new Event("resize"));
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const ssh = useSshSessions();
  const databases = useDatabases();
  const [dbSidebar, setDbSidebar] = useState<HTMLDivElement | null>(null);
  // 数据库标签里，侧栏默认是表列表，这个开关切到连接列表
  const [dbListOpen, setDbListOpen] = useState(false);
  const [dbInfo, setDbInfo] = useState<Record<string, DbInfo | null>>({});
  const reportDbInfo = useCallback((id: string, info: DbInfo | null) => setDbInfo((m) => ({ ...m, [id]: info })), []);
  // 连接页输入的密码交给新标签用一次。只放内存，不能进标签参数——那个会存进 localStorage
  const [dbReopen, setDbReopen] = useState<Record<string, number>>({});
  const dbSecrets = useRef<Record<string, string>>({});
  const takeDbSecret = useCallback((id: string) => {
    const secret = dbSecrets.current[id];
    delete dbSecrets.current[id];
    return secret;
  }, []);
  const [remoteSidebar, setRemoteSidebar] = useState<HTMLDivElement | null>(null);
  // 起不来的时候必须说话。点了菜单没反应，用户只会以为界面坏了
  const [notice, setNotice] = useState("");

  // 开一个 SSH 标签。命令行由后端拼（那边有测试盯着「留空就不传」的约定），
  // 这里只负责把结果转交给 pty_create
  const addSshTab = useCallback(
    (sessionId: string) => {
      invoke<{ path: string; args: string[] }>("ssh_launch", { sessionId })
        .then((launch) =>
          openTab({
            // 远程会话的 cwd 由远端决定，本地传什么都没意义
            cwd: "",
            shellPath: launch.path,
            shellType: "ssh",
            args: launch.args,
          }),
        )
        .catch((e) => setNotice(String(e)));
    },
    [openTab, setNotice],
  );

  // 标签多到排不下时标签条横向滚动，切过去的那个要滚进视野
  const tabStrip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabStrip.current?.querySelector(".tab.active")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length]);

  const activeTab = tabs.find((x) => x.id === activeId);
  // 远程标签里，本地的文件树 / git 状态 / 配置组全都对不上号——
  // OSC 9;9 在远端 shell 里不生效，cwd 会停在连接前的本地目录。
  // 照着渲染不是「信息少一点」，是显示错的东西
  const activeIsRemote = isRemoteTab(activeTab);

  const activeIsDb = activeTab?.shellType === "db";

  // 提交说的是本地仓库，远程标签里退回文件页；数据库标签没有文件，退回表列表
  const shownView: SideView =
    activeIsDb && (sideView === "files" || sideView === "git") ? "db" :
    sideView === "git" && activeIsRemote ? "files" : sideView;
  // 远程文件每行带大小、底下还有操作区，和历史、提交一样要宽一些
  const wideSide =
    shownView === "files" ? activeTab?.shellType === "workspace" : shownView !== "settings";
  const [mainEl, setMainEl] = useState<HTMLElement | null>(null);
  const [historyFocus, setHistoryFocus] = useState(0);

  const { gitStatus, stale: gitStale, refresh: refreshGit } = useGitStatus(
    activeIsRemote ? "" : activeCwd,
    gitDeco,
  );
  // 这两个整块传给 StatusBar，不在这里解构——它们本来就是各自内聚的一块状态
  const usageState = useUsage(activeId);
  const profiles = useProfiles();

  const [aiOpen, setAiOpen] = useState(false);
  // 首启引导：只自动弹一次，之后从 设置 → 关于 重开
  const [welcomed, setWelcomed] = usePersistedBool("ht-welcomed", false);
  const [welcomeOpen, setWelcomeOpen] = useState(!welcomed);
  const closeWelcome = useCallback(() => {
    setWelcomeOpen(false);
    setWelcomed(true);
  }, [setWelcomed, setWelcomeOpen]);
  const openHistory = useCallback(() => {
    setSideView("history");
    setSidebarOpen(true);
    setHistoryFocus((n) => n + 1);
  }, [setSidebarOpen]);
  const openGit = () => {
    setSideView("git");
    setSidebarOpen(true);
    refreshGit();
  };
  const openPage = (view: SideView) => {
    setSideView(view);
    setSidebarOpen(true);
  };
  const openSsh = () => openPage("ssh");
  const openDb = (c: DbConnection, password: string) => {
    setDbListOpen(false);
    openPage("db");
    // 一个连接一个标签，再点就回到已经开着的那个
    const open = tabs.find((x) => x.shellType === "db" && x.args[0] === c.id);
    if (open) {
      // 设置改过或者断线了就重连，用得上这个密码；都没有的话标签会把它丢掉
      if (password) dbSecrets.current[open.id] = password;
      setDbReopen((m) => ({ ...m, [open.id]: (m[open.id] ?? 0) + 1 }));
      return setActiveId(open.id);
    }
    const tab = openTab({ cwd: "", shellPath: "", shellType: "db", args: [c.id, c.environment, dbLabel(c)] });
    if (password) dbSecrets.current[tab.id] = password;
  };
  const closePage = () => setSideView("files");
  const welcomeActions = {
    onNewTab: () => addTab(),
    onAi: () => setAiOpen(true),
    onHistory: openHistory,
    onSsh: openSsh,
  };
  // 文件预览：单击文件在侧边打开
  const [preview, setPreview] = useState<{ path: string; name: string } | null>(
    null,
  );
  const openFile = (path: string, name: string) => setPreview({ path, name });

  // 功能栏。远程标签里 git 说的是本地仓库，不可用
  const railDisabled: RailKey[] = [
    ...(activeIsRemote || !gitStatus?.isRepo ? (["git"] as const) : []),
    ...(activeIsDb ? (["files"] as const) : []),
  ];
  const railActive: RailKey[] = sidebarOpen ? [shownView] : [];
  const onRail = (key: RailKey) => {
    // 再点一次当前页就收起侧栏
    if (sidebarOpen && key === shownView) setSidebarOpen(false);
    else if (key === "history") openHistory();
    else if (key === "git") openGit();
    else openPage(key);
  };

  // 新标签继承当前目录，没指定 shell 就用默认那个
  const addTab = useCallback(
    (shell?: ShellInfo) => {
      const s = shell ?? defaultShell;
      openTab({
        cwd: activeCwd,
        shellPath: s?.path ?? "",
        shellType: s?.shell_type ?? "default",
      });
    },
    [openTab, defaultShell, activeCwd],
  );

  const requestClose = useCallback(async (id: string) => {
    if (document.getElementById("dirty-" + id)) {
      const t = createT(lang);
      const ok = await askConfirm({
        title: t("tab.dirtyTitle"),
        body: t("tab.dirtyBody"),
        action: t("tab.dirtyAction"),
        danger: true,
      });
      if (!ok) return;
    }
    removeTab(id);
  }, [lang, removeTab]);

  const closeTab = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    void requestClose(id);
  };

  const tabLabel = (tab: Tab) => {
    // 远程标签的 cwd 永远拿不到（OSC 9;9 不在远端生效），所以用连接目标当标题。
    // args 的最后一项就是 [user@]host
    if (isRemoteTab(tab)) return tab.args[tab.args.length - 1] || "SSH";
    const cwd = cwdMap[tab.id];
    const b = cwd ? cwd.split(/[\\/]/).filter(Boolean).pop() : "";
    if (b) return b;
    const s = shells.find((x) => x.shell_type === tab.shellType);
    return s?.name ?? "Terminal";
  };

  // 把路径安全地嵌进对应 shell 的命令字符串：PS/bash 用字面量单引号转义，
  // cmd 用双引号包裹（Windows 文件名本就不能含引号/尖括号/管道符，双引号足以挡住 & | < > 等元字符；
  // 唯一挡不住的是 cmd 对 %VAR% 的展开——这是 cmd.exe 自身的固有限制，无法在字符串层面完全消除）
  const psQuote = (path: string) => `'${path.replace(/'/g, "''")}'`;
  const bashQuote = (path: string) => `'${path.replace(/'/g, "'\\''")}'`;
  const cmdQuote = (path: string) => `"${path}"`;

  // 这个标签的 shell 是不是 POSIX 系。
  //
  // "default" 的含义是「交给后端按系统默认 shell 推断」，而 Windows 上默认是
  // PowerShell，绝不能归进 POSIX：
  // bashQuote 的单引号转义是 '\''，PowerShell 要的是 ''，含单引号的路径会直接出错。
  // cd/cat 在 PowerShell 里恰好是 Set-Location/Get-Content 的别名，所以命令本身
  // 侥幸能跑，只有引号会露馅——正因为这样才更容易漏掉
  const isPosixShell = (st: string) =>
    st === "bash" || st === "zsh" || st === "sh";

  // 往当前标签发一条命令，按它用的 shell 选语法
  const runInActiveShell = (
    build: (q: (p: string) => string, shellType: string) => string,
  ) => {
    const st = tabs.find((x) => x.id === activeId)?.shellType ?? "default";
    const quote = st === "cmd" ? cmdQuote : isPosixShell(st) ? bashQuote : psQuote;
    invoke("pty_write", { id: activeId, data: build(quote, st) + "\r" }).catch(
      console.error,
    );
  };

  const openDirInTerminal = (path: string) =>
    runInActiveShell((q, st) =>
      st === "cmd"
        ? `cd /d ${q(path)}`
        : isPosixShell(st)
          ? `cd ${q(path)}`
          : `Set-Location -LiteralPath ${q(path)}`,
    );

  // 右键「在终端显示」：用当前 shell 打印文件内容
  const showInTerminal = (path: string) =>
    runInActiveShell((q, st) =>
      st === "cmd"
        ? `type ${q(path)}`
        : isPosixShell(st)
          ? `cat ${q(path)}`
          : `Get-Content -LiteralPath ${q(path)}`,
    );

  // ---- 搜索 ----
  // 每个终端注册一个「把命令放到提示符上」的入口，命令历史用
  const inserters = useRef<Record<string, (text: string) => boolean>>({});
  const registerInsert = useCallback(
    (id: string, insert: ((text: string) => boolean) | null) => {
      if (insert) inserters.current[id] = insert;
      else delete inserters.current[id];
    },
    [],
  );
  // 插不进去（多行命令遇上不支持 bracketed paste 的 shell，或者没有打开的标签）就复制到剪贴板，
  // 返回 false 让面板告诉用户——不能为了「插入」把一条多行命令的第一行直接执行掉
  const insertIntoActive = async (command: string) => {
    const insert = inserters.current[activeId];
    if (insert?.(command)) return true;
    await navigator.clipboard.writeText(command).catch(() => {});
    return false;
  };

  const searchAddons = useRef<Record<string, SearchAddon>>({});
  const registerSearch = useCallback((id: string, a: SearchAddon) => {
    searchAddons.current[id] = a;
  }, []);
  const unregisterSearch = useCallback((id: string) => {
    delete searchAddons.current[id];
  }, []);
  const [searchQuery, setSearchQuery] = useState("");
  // 计数带上它属于哪个标签。这样换标签时不用在 effect 里把它清空，
  // 渲染时比对一下 id 就行——上一个终端的搜索结果自然就不会显示了
  const [searchResult, setSearchResult] = useState<{
    id: string;
    resultIndex: number;
    resultCount: number;
  } | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // 命中数只有在开了 decorations 时才会上报，两件事是绑在一起的
  useEffect(() => {
    const a = searchAddons.current[activeId];
    if (!a) return;
    const sub = a.onDidChangeResults((r) =>
      setSearchResult({ id: activeId, ...r }),
    );
    return () => sub.dispose();
  }, [activeId]);

  const activeResult =
    searchResult?.id === activeId ? searchResult : null;

  const runSearch = (q: string, dir: number, incremental = false) => {
    const a = searchAddons.current[activeId];
    if (!a) return;
    if (!q) {
      // 清空搜索框就该把高亮一起收掉，否则满屏黄块留在那儿
      a.clearDecorations();
      setSearchResult(null);
      return;
    }

    // incremental：打字过程中不往下一个结果跳，只在当前位置往后找。
    // 之前每敲一个字符都 findNext，视口会跟着来回蹦
    const opts = { decorations: SEARCH_DECORATIONS, incremental };
    if (dir >= 0) a.findNext(q, opts);
    else a.findPrevious(q, opts);
  };

  const noMatch = !!searchQuery && activeResult?.resultCount === 0;

  // 全局快捷键。removeTab / switchTab 由 useTabs 保证引用稳定且内部读的是最新标签列表，
  // 所以这里不用再把 tabs 塞进依赖数组——那正是之前"关掉的标签被 Ctrl+W 复活"的成因
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return;
      // 正在等用户确认时别让快捷键在背后关标签、开标签
      if (document.querySelector("[role=alertdialog]")) {
        if (["KeyT", "KeyW", "KeyF", "Tab", "Equal", "Minus", "Digit0"].includes(e.code)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      const stop = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      if (!e.shiftKey && e.code === "KeyT") {
        stop();
        addTab();
      } else if (!e.shiftKey && e.code === "KeyW") {
        stop();
        void requestClose(activeId);
      } else if (e.code === "Tab") {
        stop();
        switchTab(e.shiftKey ? -1 : 1);
      } else if (e.shiftKey && e.code === "KeyH") {
        // 必须在这里拦下：不拦的话 xterm 会把 Ctrl+H 当退格发给 shell
        stop();
        openHistory();
      } else if (e.shiftKey && e.code === "KeyK") {
        stop();
        setAiOpen(true);
      } else if (!e.shiftKey && e.code === "KeyF") {
        stop();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.code === "Equal") {
        stop();
        setFontSize((f) => Math.min(28, f + 1));
      } else if (e.code === "Minus") {
        stop();
        setFontSize((f) => Math.max(8, f - 1));
      } else if (e.code === "Digit0") {
        stop();
        setFontSize(14);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [addTab, requestClose, switchTab, activeId, setFontSize, openHistory]);

  return (
    <LangContext.Provider value={{ lang, setLang, t }}>
      <div className="app">
        <header className="topbar" data-tauri-drag-region>
          <button className="topbar-logo" title={t("about.showWelcome")} onClick={() => setWelcomeOpen(true)}>
            <img src={logo} alt="" />
          </button>
          <div className="tabs">
            <div className="tab-strip" ref={tabStrip}>
            {tabs.map((tab) => (
              <div
                key={tab.id}
                className={
                  "tab" +
                  (tab.id === activeId ? " active" : "") +
                  (tab.id in exitedMap ? " exited" : "") +
                  (isRemoteTab(tab) ? " remote" : "")
                }
                onClick={() => setActiveId(tab.id)}
              >
                <Icon name={tab.shellType === "db" ? "database" : isRemoteTab(tab) ? "server" : "terminal"} size={14} className="tab-icon" />
                <span
                  className="tab-title"
                  title={
                    tab.id in exitedMap
                      ? t("tab.exitedTitle")
                      : (cwdMap[tab.id] ?? "")
                  }
                >
                  {tabLabel(tab)}
                </span>
                {tab.shellType !== "ssh" && isRemoteTab(tab) && tab.args[1] === "production" && (
                  <span className="tab-env">{t("tab.production")}</span>
                )}
                {tabs.length > 1 && (
                  <span
                    className="tab-close"
                    title={t("tab.close", { mod: shortcutMod })}
                    onClick={(e) => closeTab(tab.id, e)}
                  >
                    <Icon name="x" size={12} />
                  </span>
                )}
              </div>
            ))}
            </div>

            <div className="tab-add-group">
              <button className="tab-add" title={t("tab.new", { mod: shortcutMod })} onClick={() => { setShellMenu(false); addTab(); }}>
                <Icon name="plus" size={16} />
              </button>
              {(shells.length > 1 || ssh.sessions.length > 0) && (
                <button
                  className="tab-add-caret"
                  title={t("tab.selectShell")}
                  aria-haspopup="menu"
                  aria-expanded={shellMenu}
                  onClick={() => setShellMenu((v) => !v)}
                >
                  <Icon name="chevronDown" size={14} />
                </button>
              )}
              {shellMenu && (
                <Menu label={t("tab.selectShell")} className="shell-menu" onClose={() => setShellMenu(false)}>
                  {shells.map((s) => (
                    <MenuItem
                      key={s.id}
                      icon="terminal"
                      keys={s.id === defaultShell?.id ? "Ctrl+T" : undefined}
                      onSelect={() => {
                        addTab(s);
                        setShellMenu(false);
                      }}
                    >
                      {s.name}
                    </MenuItem>
                  ))}
                  {/* 系统没有 ssh 客户端时整组都不出现——列一堆点了会报错的项没有意义 */}
                  {ssh.clientPath && ssh.sessions.length > 0 && (
                    <>
                      <MenuSep />
                      <div className="menu-note">{t("tab.sshNote")}</div>
                      {ssh.sessions.map((sess) => (
                        <MenuItem
                          key={sess.id}
                          icon="server"
                          title={sess.note || undefined}
                          onSelect={() => {
                            addSshTab(sess.id);
                            setShellMenu(false);
                          }}
                        >
                          {sshLabel(sess)}
                        </MenuItem>
                      ))}
                    </>
                  )}
                </Menu>
              )}
            </div>
          </div>

          <div className="topbar-right">
            <div className={"search-box" + (noMatch ? " no-match" : "")}>
              <Icon name="search" size={14} className="search-icon" />
              <input
                ref={searchInputRef}
                value={searchQuery}
                placeholder={t("search.placeholder", { mod: shortcutMod })}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  runSearch(e.target.value, 1, true);
                }}
                onKeyDown={(e) => {
                  // 打字只高亮，回车才跳到下一个（Shift+回车往回跳）
                  if (e.key === "Enter") runSearch(searchQuery, e.shiftKey ? -1 : 1);
                  else if (e.key === "Escape") {
                    setSearchQuery("");
                    runSearch("", 1);
                  }
                }}
              />
              {searchQuery && activeResult && (
                <span className="search-count">
                  {activeResult.resultCount === 0
                    ? t("search.none")
                    : `${activeResult.resultIndex + 1}/${activeResult.resultCount}`}
                </span>
              )}
              {!searchQuery && <Kbd keys="Ctrl+F" />}
            </div>
            <button className="ai-btn" title={t("toolbar.ai")} onClick={() => setAiOpen(true)}>
              <Icon name="sparkles" size={15} />
              <span>{t("toolbar.aiShort")}</span>
            </button>
            <div className="win-controls">
              <button className="win-btn" title={t("win.minimize")} onClick={() => appWindow?.minimize()}>
                <svg width="10" height="10" viewBox="0 0 10 10">
                  <rect y="4.5" width="10" height="1" fill="currentColor" />
                </svg>
              </button>
              <button className="win-btn" title={t("win.maximize")} onClick={() => appWindow?.toggleMaximize()}>
                <svg width="10" height="10" viewBox="0 0 10 10">
                  <rect x="0.5" y="0.5" width="9" height="9" fill="none" stroke="currentColor" />
                </svg>
              </button>
              <button className="win-btn win-close" title={t("win.close")} onClick={() => appWindow?.close()}>
                <svg width="10" height="10" viewBox="0 0 10 10">
                  <path d="M1 1 L9 9 M9 1 L1 9" stroke="currentColor" strokeWidth="1.2" />
                </svg>
              </button>
            </div>
          </div>
        </header>

        <div className="body">
          <Rail active={railActive} disabled={railDisabled} onSelect={onRail} />
          {/* 收起时用 hidden 而不是卸载：远程文件面板挂在里面，卸载会丢掉它的状态 */}
          <aside className="sidebar" hidden={!sidebarOpen} style={{ flexBasis: wideSide ? wideWidth : sidebarWidth }}>
            {/* 文件页和提交页切走时只隐藏：展开的目录、远程面板、写了一半的提交信息都要留着 */}
            <div className="side-page" hidden={shownView !== "files"}>
              {activeIsRemote ? (
                // 两个 div 必须有不同的 key：远程文件面板 portal 在前一个里，节点被复用时会被提示文字冲掉，
                // React 随后移除面板就会报错，整个界面变空白
                activeTab?.shellType === "workspace" ? <div key="files" className="remote-sidebar" ref={setRemoteSidebar} /> :
                <div key="hint" className="sidebar-remote">{t("sidebar.remote")}</div>
              ) : (
              <FileTree
                rootPath={activeCwd}
                activePath={preview?.path}
                onOpenDir={openDirInTerminal}
                onOpenFile={openFile}
                onShowInTerminal={showInTerminal}
                showHidden={showHidden}
                gitStatus={gitDeco ? gitStatus : null}
                gitDeco={gitDeco}
              />
              )}
            </div>
            <GitPanel
              visible={sidebarOpen && shownView === "git"}
              main={mainEl}
              cwd={activeCwd}
              gitStatus={gitStatus}
              stale={gitStale}
              commitTypes={commitTypes}
              onRefresh={refreshGit}
            />
            <SshPanel
              visible={sidebarOpen && shownView === "ssh"}
              main={mainEl}
              sessions={ssh.sessions}
              clientPath={ssh.clientPath}
              onChanged={ssh.refresh}
              onConnect={(s) => {
                openTab({ cwd: "", shellPath: "", shellType: "workspace", args: [s.id, s.environment || "", sshLabel(s)] });
                closePage();
              }}
            />
            <DbPanel
              visible={sidebarOpen && shownView === "db" && (!activeIsDb || dbListOpen)}
              main={mainEl}
              connections={databases.connections}
              loadError={databases.error}
              sshSessions={ssh.sessions}
              onChanged={databases.refresh}
              onOpen={openDb}
              onBack={activeIsDb ? () => setDbListOpen(false) : undefined}
            />
            <div className="side-page" hidden={shownView !== "db" || !activeIsDb || dbListOpen} ref={setDbSidebar} />
            <ProfilePanel
              visible={sidebarOpen && shownView === "profiles"}
              main={mainEl}
              incoming={profiles.store}
              onChanged={profiles.refresh}
              onSwitch={profiles.switchTo}
              onClose={closePage}
            />
            <SettingsPanel
              visible={sidebarOpen && shownView === "settings"}
              main={mainEl}
              onShowWelcome={() => {
                closePage();
                setWelcomeOpen(true);
              }}
              onClose={closePage}
              currentTheme={theme.id}
              onSelectTheme={setTheme}
              lightActive={effectiveTheme.id === "light"}
              bgImage={bgImage}
              overlay={overlay}
              bgError={bgError}
              onPickBg={pickBg}
              onClearBg={() => pickBg("")}
              onOverlay={setOverlay}
              appearance={appearance}
              onAppearance={setAppearance}
              uiZoom={uiZoom}
              onUiZoom={setUiZoom}
              showHidden={showHidden}
              onShowHidden={setShowHidden}
              gitDeco={gitDeco}
              onGitDeco={setGitDeco}
              webgl={webgl}
              onWebgl={setWebgl}
              cursorBlink={cursorBlink}
              onCursorBlink={setCursorBlink}
              scrollback={scrollback}
              onScrollback={setScrollback}
              commitTypes={commitTypesRaw}
              debugInput={debugInput}
              onDebugInput={setDebugInput}
              onCommitTypes={setCommitTypesRaw}
            />
            {sidebarOpen && shownView === "history" && (
              <HistoryPanel
                shellType={activeTab?.shellType}
                onInsert={insertIntoActive}
                onClose={closePage}
                focusKey={historyFocus}
              />
            )}
          </aside>

          <div
            className="sidebar-resizer"
            hidden={!sidebarOpen}
            onMouseDown={startSidebarDrag}
            title={t("sidebar.resize")}
          />

          <main className="main" ref={setMainEl}>
            <div
              className="bg-layer"
              style={{ backgroundImage: bgImage ? `url(${bgImage})` : "none" }}
            />
            <div
              className="bg-overlay"
              style={{ background: effectiveTheme.ui.base, opacity: bgImage ? overlay : 1 }}
            />
            {tabs.map((tab) => {
              if (tab.shellType === "db") {
                return (
                  <DbWorkspace
                    key={tab.id}
                    active={tab.id === activeId}
                    tabId={tab.id}
                    connection={databases.connections.find((c) => c.id === tab.args[0])}
                    name={tabLabel(tab)}
                    sidebar={dbSidebar}
                    queries={databases.queries}
                    reopen={dbReopen[tab.id] ?? 0}
                    takeSecret={takeDbSecret}
                    onSaveQueries={databases.saveQueries}
                    onInfo={reportDbInfo}
                    onConnections={() => {
                      setDbListOpen(true);
                      openPage("db");
                    }}
                    onAiSetup={() => openPage("profiles")}
                  />
                );
              }
              const View = tab.shellType === "workspace" ? RemoteWorkspace : TerminalView;
              return <View
                sidebar={remoteSidebar}
                key={tab.id}
                sessionId={tab.id}
                active={tab.id === activeId}
                onCwd={handleCwd}
                termTheme={effectiveTheme.terminal}
                initialCwd={tab.initialCwd}
                fontSize={fontSize}
                cursorBlink={cursorBlink}
                webgl={webgl}
                scrollback={scrollback}
                shellPath={tab.shellPath}
                shellType={tab.shellType}
                args={tab.args}
                onRegisterSearch={registerSearch}
                onRegisterInsert={registerInsert}
                debugInput={debugInput && !isRemoteTab(tab)}
                onUnregisterSearch={unregisterSearch}
                onExit={markExited}
                onRestarted={clearExited}
              />;
            })}
            {tabs.length === 0 && <EmptyState {...welcomeActions} />}
            {preview && !activeIsRemote && (
              <PreviewPanel
                path={preview.path}
                name={preview.name}
                onClose={() => setPreview(null)}
              />
            )}
          </main>
        </div>

        <StatusBar
          remote={activeIsRemote}
          remoteName={activeTab && activeIsRemote ? tabLabel(activeTab) : ""}
          remoteEnv={activeTab && activeTab.shellType !== "ssh" && activeIsRemote ? (activeTab.args[1] ?? "") : ""}
          db={activeIsDb ? (dbInfo[activeId] ?? null) : undefined}
          gitStatus={gitStatus}
          onOpenGit={openGit}
          profiles={profiles}
          usage={usageState}
          fontSize={fontSize}
          tabCount={tabs.length}
          themeName={effectiveTheme.name}
          osVersion={osVersion}
        />
      </div>

      {/* 起不来的原因得说出来。SSH 那条路上最常见的是「系统里没有 ssh 客户端」，
          静默失败会让用户以为是菜单坏了 */}
      {notice && (
        <div className="app-notice" role="alert">
          <Icon name="alert" size={16} />
          <span>{notice}</span>
          <button className="sidebar-actions" title={t("settings.close")} aria-label={t("settings.close")} onClick={() => setNotice("")}>
            <Icon name="x" size={14} />
          </button>
        </div>
      )}

      {aiOpen && (
        <AiDraftPanel
          shellType={activeTab?.shellType}
          onInsert={insertIntoActive}
          onClose={() => setAiOpen(false)}
          onSetup={() => {
            setAiOpen(false);
            openPage("profiles");
          }}
        />
      )}

      <ConfirmHost />
      {welcomeOpen && <Welcome {...welcomeActions} onClose={closeWelcome} />}
    </LangContext.Provider>
  );
}

export default App;
