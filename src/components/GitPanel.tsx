import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { useT } from "../i18n";
import type { GitStatus } from "./FileTree";
import Icon, { BraceMark } from "./Icon";
import { parseDiff } from "./gitDiff";

// 默认的提交类型：Conventional Commits / Angular 那套通用集，不是本项目
// CONTRIBUTING 里那七个——Brace 是给别人用的工具，别人的仓库没义务守我们的规范。
// 团队有自己一套的，在 设置 → 常规 → Git 里覆盖掉
export const DEFAULT_COMMIT_TYPES =
  "feat, fix, docs, style, refactor, perf, test, build, ci, chore, revert";

// 自定义列表按逗号（中英文都认）或空白切开；全填了空格就退回默认，
// 免得误清空之后面板上一个类型都没有
export function parseCommitTypes(raw: string): string[] {
  const list = raw
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : parseCommitTypes(DEFAULT_COMMIT_TYPES);
}

// 拼成 type(scope): 描述。没选类型就原样用，不强制——
// 临时提交、WIP 这种场合硬套规范只会让人绕过面板去敲命令行
function composeMessage(type: string, scope: string, body: string): string {
  const text = body.trim();
  if (!type) return text;
  const head = scope.trim() ? `${type}(${scope.trim()}): ` : `${type}: `;
  // 多行时前缀只落在第一行（也就是 subject），空行之后的正文段落原样保留
  return head + text;
}

// 状态码 → 装饰色 class（复用文件树那套 git-* 颜色）
const STATUS_CLASS: Record<string, string> = {
  M: "git-modified",
  A: "git-added",
  "?": "git-untracked",
  D: "git-deleted",
  R: "git-renamed",
};

const fileName = (abs: string) => abs.split(/[\\/]/).pop() || abs;

const SIGN = { add: "+", del: "-", ctx: "", hunk: "", meta: "" };

// 盖在终端区上层，和文件预览同一个位置。text 为 undefined 表示还在读
function DiffView({ path, text, onClose }: { path: string; text?: string; onClose: () => void }) {
  const t = useT();
  const rows = useMemo(() => parseDiff(text ?? ""), [text]);
  const count = (kind: string) => rows.filter((r) => r.kind === kind).length;
  return (
    <section className="diff-panel" aria-label={fileName(path)}>
      <div className="preview-head">
        <Icon name="file" size={15} />
        <span className="diff-path" title={path}>{path}</span>
        <span className="diff-count add">+{count("add")}</span>
        <span className="diff-count del">-{count("del")}</span>
        <button className="sidebar-actions" title={t("git.close")} aria-label={t("git.close")} onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      </div>
      {text === undefined ? (
        <div className="git-empty">…</div>
      ) : rows.length === 0 ? (
        <div className="git-empty">{t("git.noDiff")}</div>
      ) : (
        <div className="diff-body">
          <div className="diff-rows">
            {rows.map((r, i) => (
              <div key={i} className={"diff-row " + r.kind}>
                <span className="diff-no">{r.oldNo}</span>
                <span className="diff-no">{r.newNo}</span>
                <span className="diff-sign">{SIGN[r.kind]}</span>
                <span className="diff-text">{r.text}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

// Git 提交面板：勾选改动 → 看 diff → 写信息 → Commit / Commit & Push。
// 刻意不做逐行暂存——那是编辑器的活，在终端侧边栏里做只会把自己搞复杂。
// 但"提交前看得见自己在提交什么"是底线，所以 diff 和按文件勾选必须有
export default function GitPanel({
  visible,
  main,
  cwd,
  gitStatus,
  stale,
  commitTypes,
  onRefresh,
}: {
  // 切到别的侧栏页时只隐藏不卸载，写了一半的提交信息还在
  visible: boolean;
  main: HTMLElement | null; // diff 画在主区
  cwd: string;
  gitStatus: GitStatus | null;
  // gitStatus 还是上一个目录的。这时提交会把 A 仓库的勾选用到 B 仓库上，必须拦住
  stale: boolean;
  commitTypes: string[];
  onRefresh: () => void;
}) {
  const t = useT();
  const [message, setMessage] = useState("");
  const [type, setType] = useState("");
  const [scope, setScope] = useState("");
  const [busy, setBusy] = useState(false);
  // 三态而不是两态：「已提交但没推上去」既不是成功也不是失败，
  // 归到任何一边都会让用户做错事——归成功他不知道要补 push，归失败他会重复提交
  const [result, setResult] = useState<{
    kind: "ok" | "warn" | "err";
    msg: string;
  } | null>(null);

  // 只列真正的改动，忽略 ignored（"!"）
  const entries = Object.entries(gitStatus?.files ?? {}).filter(
    ([, code]) => code !== "!",
  );

  // null = 全选（默认，保持"点开就能提交"的手感）。用户动过勾选之后才记具体集合：
  // 面板常驻在侧栏里，开着的时候会冒出新改动，那些不能悄悄混进已经挑好的一批
  const [manual, setManual] = useState<Set<string> | null>(null);
  const isSelected = (path: string) => manual === null || manual.has(path);
  // 按当前列表过滤：勾过的文件可能已经在别处提交掉了
  const selected = entries.map(([p]) => p).filter(isSelected);
  const allSelected = entries.length > 0 && selected.length === entries.length;

  const toggleFile = (path: string) => {
    const next = new Set(selected);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setManual(next);
  };
  const toggleAll = () => setManual(allSelected ? new Set() : null);

  // 正在看 diff 的文件。它要是不在改动列表里了（提交掉了、切到别的仓库），就当没打开
  const [wantPath, setOpenPath] = useState("");
  const openPath = entries.some(([p]) => p === wantPath) ? wantPath : "";
  const [diff, setDiff] = useState<{ path: string; text: string }>();
  useEffect(() => {
    if (!visible || !openPath) return;
    let alive = true;
    const show = (text: string) => alive && setDiff({ path: openPath, text });
    invoke<string>("git_diff", { cwd, path: openPath }).then(show, (e) => show(String(e)));
    return () => {
      alive = false;
    };
    // gitStatus 每次刷新都是新对象，借它让开着的 diff 跟着文件内容更新
  }, [visible, cwd, openPath, gitStatus]);

  // 路径相对仓库里的公共目录显示。后端没给仓库根目录，用当前目录截；截不掉就只显示上一级
  const dirName = (abs: string) => {
    const dir = abs.split(/[\\/]/).slice(0, -1).join("/");
    const base = cwd.split(/[\\/]/).filter(Boolean).join("/");
    if (dir.toLowerCase() === base.toLowerCase()) return "";
    if (dir.toLowerCase().startsWith(base.toLowerCase() + "/")) return dir.slice(base.length + 1);
    return dir.split("/").pop() ?? "";
  };

  const composed = composeMessage(type, scope, message);
  const canCommit = !busy && !stale && !!message.trim() && selected.length > 0;

  const commit = async (push: boolean) => {
    if (!canCommit) return;
    setBusy(true);
    setResult(null);
    try {
      const outcome = await invoke<{
        committed: boolean;
        pushed: boolean;
        pushError: string | null;
      }>("git_commit", {
        cwd,
        message: composed,
        push,
        paths: selected,
        // 全选时走 add -A，省得把几百个路径拼进命令行
        all: allSelected,
      });
      // 推送失败但提交已完成：明确说清「提交在本地了，别再点一次」，
      // 否则用户会重复提交出一个空 commit
      if (outcome.pushError) {
        setResult({
          kind: "warn",
          msg: t("git.committedPushFailed", { e: outcome.pushError }),
        });
      } else {
        setResult({
          kind: "ok",
          msg: outcome.pushed ? t("git.pushed") : t("git.committed"),
        });
      }
      // 提交确实发生了，表单该清空——不管推送成没成
      setMessage("");
      // 类型和范围也清掉：下一次提交多半不是同一类改动，留着容易顺手误用
      setType("");
      setScope("");
      setOpenPath("");
      setManual(null); // 让下一批改动重新默认全选
      onRefresh();
    } catch (e) {
      setResult({ kind: "err", msg: String(e) });
    }
    setBusy(false);
  };

  return (
    <section className="side-page" hidden={!visible}>
      <div className="sidebar-head">
        <span title={cwd}>
          {gitStatus?.branch ? t("git.commitTo", { branch: gitStatus.branch }) : t("git.title")}
        </span>
        <button className="sidebar-actions" title={t("sidebar.refresh")} aria-label={t("sidebar.refresh")} onClick={onRefresh}>
          <Icon name="refresh" size={13} />
        </button>
      </div>

      {!gitStatus?.isRepo ? (
        <div className="git-empty">{t("git.notRepo")}</div>
      ) : (
        <>
          <div className="git-changes-head">
            {entries.length > 0 ? (
              <label className="git-all">
                <input type="checkbox" checked={allSelected} onChange={toggleAll} />
                {t("git.selected", { n: selected.length, total: entries.length })}
              </label>
            ) : (
              t("git.noChanges")
            )}
          </div>

          <div className="git-list">
            {entries.map(([abs, code]) => {
              const open = abs === openPath;
              return (
                <div key={abs} className={"git-item" + (open ? " open" : "")} title={abs}>
                  {open && <BraceMark side="left" />}
                  <input
                    type="checkbox"
                    aria-label={fileName(abs)}
                    checked={isSelected(abs)}
                    onChange={() => toggleFile(abs)}
                  />
                  <button
                    className="git-file"
                    aria-pressed={open}
                    onClick={() => setOpenPath(open ? "" : abs)}
                  >
                    <span>{fileName(abs)}</span>
                    <span className="git-dir">{dirName(abs)}</span>
                  </button>
                  <span className={"git-badge " + (STATUS_CLASS[code] || "")}>{code}</span>
                  {open && <BraceMark side="right" />}
                </div>
              );
            })}
          </div>

          <div className="git-form">
            <div className="git-type-row">
              {commitTypes.map((ty) => (
                <button
                  key={ty}
                  className={"git-type" + (type === ty ? " on" : "")}
                  aria-pressed={type === ty}
                  // 再点一次取消选中：不想守规范的时候不该被逼着守
                  onClick={() => setType(type === ty ? "" : ty)}
                >
                  {ty}
                </button>
              ))}
            </div>
            <input
              className="git-scope"
              value={scope}
              spellCheck={false}
              placeholder={t("git.scopePlaceholder")}
              aria-label={t("git.scopePlaceholder")}
              onChange={(e) => setScope(e.target.value)}
            />
            <textarea
              className="git-message"
              placeholder={t("git.messagePlaceholder")}
              aria-label={t("git.messagePlaceholder")}
              value={message}
              spellCheck={false}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  commit(false);
                }
              }}
            />
            {/* 选了类型才预览——没选的话预览就等于原文，纯占地方。
                完整显示而不是只给第一行：多行信息里「标题和正文之间要不要空行」
                这种坑，只有把最终结果整个摆出来才看得见 */}
            {type && message.trim() && <pre className="git-preview">{composed}</pre>}
            {result && (
              <div className={"git-result " + result.kind} role="status">
                {result.msg}
              </div>
            )}
            <div className="git-actions">
              <button className="git-btn" disabled={!canCommit} onClick={() => commit(true)}>
                {t("git.commitPush")}
              </button>
              <button className="git-btn primary" disabled={!canCommit} onClick={() => commit(false)}>
                {busy ? t("git.committing") : t("git.commit")}
              </button>
            </div>
          </div>
        </>
      )}

      {visible &&
        openPath &&
        main &&
        createPortal(
          <DiffView path={openPath} text={diff?.path === openPath ? diff.text : undefined} onClose={() => setOpenPath("")} />,
          main,
        )}
    </section>
  );
}
