import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../i18n";
import Icon, { BraceMark } from "./Icon";
import {
  dayGroup,
  HISTORY_CHANGED,
  historyUnsupportedReason,
  relativeTime,
  visibleEntries,
  type HistoryEntry,
} from "./historyView";

interface Props {
  // 当前标签的 shell 类型：cmd / SSH 不记历史，要明说，而不是给一个看起来坏掉的空列表
  shellType: string | undefined;
  // 插入到当前终端，不执行。返回 false 表示没能安全插入（已改为复制到剪贴板）
  onInsert: (command: string) => Promise<boolean>;
  onClose: () => void;
  // 每次要求打开面板就加一。面板已经开着时再按 Ctrl+Shift+H，靠它把焦点拉回搜索框
  focusKey: number;
}

export default function HistoryPanel({ shellType, onInsert, onClose, focusKey }: Props) {
  const t = useT();
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [selected, setSelected] = useState(0);
  const [notice, setNotice] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  // 「几分钟前」以上一次读列表的时刻为准
  const [now, setNow] = useState(() => Date.now());
  const inputRef = useRef<HTMLInputElement>(null);
  // 打开面板前焦点在哪（通常是终端），Esc 关掉时还回去，接着就能打字
  const openerRef = useRef<Element | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const reload = useCallback(
    () =>
      invoke<HistoryEntry[]>("history_list")
        .then((list) => {
          setEntries(list);
          setNow(Date.now());
          setError("");
        })
        .catch((e) => setError(String(e))),
    [],
  );

  // 面板常驻在侧栏里，终端每跑完一条命令就重新读一次
  useEffect(() => {
    void reload();
    window.addEventListener(HISTORY_CHANGED, reload);
    return () => window.removeEventListener(HISTORY_CHANGED, reload);
  }, [reload]);

  useEffect(() => {
    if (document.activeElement !== inputRef.current) openerRef.current = document.activeElement;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusKey]);

  const shown = useMemo(
    () => visibleEntries(entries, query, favoritesOnly),
    [entries, query, favoritesOnly],
  );
  // 列表一变，选中项可能越界
  const current = Math.min(selected, Math.max(0, shown.length - 1));

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${current}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const insert = async (e: HistoryEntry | undefined) => {
    if (!e) return;
    // 插入后焦点已经回到终端，面板留着，方便接着找下一条
    setNotice((await onInsert(e.command)) ? "" : t("history.copiedMultiline"));
  };

  // 收藏和删除都按命令文本作用到所有同名条目：列表里一行代表一条命令，
  // 只改最近那一次的话，更早那次的收藏会让它「删不掉」或「取消不了」
  const sameCommand = (cmd: string) => entries.filter((x) => x.command === cmd);
  const toggleFavorite = async (e: HistoryEntry) => {
    const ids = e.favorite ? sameCommand(e.command).filter((x) => x.favorite) : [e];
    try {
      for (const x of ids) {
        await invoke("history_set_favorite", { id: x.id, favorite: !e.favorite });
      }
    } catch (err) {
      setError(String(err));
    }
    reload();
  };
  const remove = async (e: HistoryEntry) => {
    try {
      for (const x of sameCommand(e.command)) {
        await invoke("history_delete", { id: x.id });
      }
    } catch (err) {
      setError(String(err));
    }
    reload();
  };
  const clearAll = async () => {
    setConfirmClear(false);
    await invoke("history_clear").catch((err) => setError(String(err)));
    reload();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      if (openerRef.current instanceof HTMLElement) openerRef.current.focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelected(Math.min(current + 1, shown.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelected(Math.max(current - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      insert(shown[current]);
    }
  };

  const unsupported = historyUnsupportedReason(shellType);
  const when = (at: number) => {
    const r = relativeTime(at, now);
    return t(r.key, r.n === undefined ? undefined : { n: String(r.n) });
  };

  // 列表按天分组，组头插在每组第一条前面
  const today = new Date(now);
  let lastGroup = "";

  return (
    <section className="side-page" onKeyDown={onKeyDown}>
      <div className="sidebar-head">
        <span>{t("history.title")}</span>
        {entries.length > 0 && !confirmClear && (
          <button className="side-link" onClick={() => setConfirmClear(true)}>
            {t("history.clear")}
          </button>
        )}
      </div>

      {confirmClear && (
        <div className="hist-note hist-confirm">
          <span>{t("history.clearConfirm")}</span>
          <button onClick={clearAll}>{t("history.clearYes")}</button>
          <button onClick={() => setConfirmClear(false)}>{t("history.clearNo")}</button>
        </div>
      )}

      <div className="hist-bar">
        <label className="search-box">
          <Icon name="search" size={14} />
          <input
            ref={inputRef}
            value={query}
            placeholder={t("history.search")}
            aria-label={t("history.search")}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
            }}
          />
        </label>
        <button
          className={"hist-filter" + (favoritesOnly ? " on" : "")}
          aria-pressed={favoritesOnly}
          aria-label={t("history.favoritesOnly")}
          title={t("history.favoritesOnly")}
          onClick={() => {
            setFavoritesOnly((v) => !v);
            setSelected(0);
          }}
        >
          <Icon name="star" size={15} />
        </button>
      </div>

      {unsupported && <div className="hist-note">{t(unsupported)}</div>}
      {notice && <div className="hist-note">{notice}</div>}
      {error && <div className="hist-note hist-error">{error}</div>}

      <div className="hist-list" ref={listRef}>
        {shown.length === 0 ? (
          <div className="git-empty">
            {entries.length === 0 ? t("history.empty") : t("history.noMatch")}
          </div>
        ) : (
          shown.map((e, i) => {
            const group = dayGroup(e.at, today);
            const head = group !== lastGroup;
            lastGroup = group;
            const on = i === current;
            return (
              <Fragment key={e.id}>
                {head && <h3 className="hist-day">{t(group)}</h3>}
                <div
                  data-index={i}
                  className={"hist-row" + (on ? " selected" : "")}
                  onMouseEnter={() => setSelected(i)}
                  onClick={() => insert(e)}
                  title={e.command + "\n" + e.cwd}
                >
                  <BraceMark side="left" />
                  <div className="hist-text">
                    <div className="hist-cmd">{e.command}</div>
                    <div className="hist-meta">
                      <span className="hist-cwd">{e.cwd.split(/[\\/]/).filter(Boolean).pop() || e.cwd}</span>
                      <span>{when(e.at)}</span>
                      {e.exitCode !== 0 && (
                        <span className="hist-exit">
                          {t("history.exitCode")} {e.exitCode}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    className="hist-del"
                    title={t("history.delete")}
                    aria-label={t("history.delete")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      remove(e);
                    }}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                  <button
                    className={"hist-star" + (e.favorite ? " on" : "")}
                    title={e.favorite ? t("history.unfavorite") : t("history.favorite")}
                    aria-label={e.favorite ? t("history.unfavorite") : t("history.favorite")}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      toggleFavorite(e);
                    }}
                  >
                    <Icon name="star" size={14} />
                  </button>
                  <BraceMark side="right" />
                </div>
              </Fragment>
            );
          })
        )}
      </div>

      <div className="hist-foot">{t("history.hint")}</div>
    </section>
  );
}
