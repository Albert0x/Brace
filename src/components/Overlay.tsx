import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n";
import Icon, { BraceMark, Kbd, type IconName } from "./Icon";
import { setConfirmHost, type ConfirmRequest } from "./confirm";
import "./controls.css";
import "./overlay.css";

// 打开时把焦点拿进来，关掉后还给原来的地方（多半是终端，用户能接着打字）
function useFocusScope(ref: RefObject<HTMLElement | null>) {
  const previous = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = ref.current!;
    const now = document.activeElement;
    if (now instanceof HTMLElement && !el.contains(now)) previous.current = now;
    (el.querySelector<HTMLElement>("[data-autofocus]") ?? el).focus();
    return () => {
      // 焦点已经主动去了别处（比如命令插进了终端）就不抢回来
      if (!document.activeElement || document.activeElement === document.body) previous.current?.focus();
    };
  }, [ref]);
}

// 弹窗的壳：遮罩、Esc / 点遮罩关闭、Tab 不跑出去。内容怎么排由调用方决定
export function Modal({ label, role = "dialog", className = "", onClose, children }: {
  label: string;
  role?: "dialog" | "alertdialog"; // alertdialog 打开时全局快捷键停用，见 App
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusScope(ref);

  const onKeyDown = (e: React.KeyboardEvent) => {
    // 输入法选字时的 Esc 是取消选字，不是关弹窗
    if (e.key === "Escape" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === "Tab" && !e.ctrlKey) {
      const items = [...ref.current!.querySelectorAll<HTMLElement>("button, input, textarea, select, a[href]")]
        .filter((x) => !x.matches(":disabled"));
      const edge = e.shiftKey ? items[0] : items[items.length - 1];
      if (!items.length || document.activeElement === edge || document.activeElement === ref.current && e.shiftKey) {
        e.preventDefault();
        (e.shiftKey ? items[items.length - 1] : items[0])?.focus();
      }
    }
  };

  return createPortal(
    // 用 mousedown 判断：在输入框里拖选文字、松手时滑到遮罩上，不该把弹窗关掉
    <div className="modal-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={"modal ctl " + className} role={role} aria-modal="true" aria-label={label} tabIndex={-1} onKeyDown={onKeyDown}>
        {children}
      </div>
    </div>,
    document.body,
  );
}

// 标准对话框：图标 + 标题、内容、右下角一排按钮
export function Dialog({ title, icon, danger, role, onClose, actions, children }: {
  title: string;
  icon: IconName;
  danger?: boolean;
  role?: "dialog" | "alertdialog";
  onClose: () => void;
  actions: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Modal label={title} role={role} className={"dialog" + (danger ? " danger" : "")} onClose={onClose}>
      <header>
        <Icon name={icon} size={18} />
        <h2>{title}</h2>
      </header>
      {children && <div className="dialog-body">{children}</div>}
      <footer>{actions}</footer>
    </Modal>
  );
}

// askConfirm() 的界面，整个应用挂一个
export function ConfirmHost() {
  const t = useT();
  const [req, setReq] = useState<ConfirmRequest | null>(null);
  useEffect(() => {
    setConfirmHost(setReq);
    return () => setConfirmHost(null);
  }, []);
  if (!req) return null;
  return (
    <Dialog
      title={req.title}
      icon="alert"
      danger={req.danger}
      role="alertdialog"
      onClose={() => req.done(false)}
      actions={
        <>
          {/* 会丢东西的操作默认停在「取消」上，顺手一个回车不至于出事 */}
          <button data-autofocus={req.danger || undefined} onClick={() => req.done(false)}>{t("update.cancel")}</button>
          <button className={req.danger ? "rf-danger" : "rf-primary"} data-autofocus={!req.danger || undefined} onClick={() => req.done(true)}>
            {req.action}
          </button>
        </>
      }
    >
      {req.body && <p>{req.body}</p>}
    </Dialog>
  );
}

// 菜单。给了 at 就是右键菜单，出现在鼠标处并避开窗口边缘；
// 没给就原地渲染，由外层容器定位，触发按钮要和它放在同一个容器里
export function Menu({ label, at, className = "", onClose, children }: {
  label: string;
  at?: { x: number; y: number };
  className?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useFocusScope(ref);

  const x = at?.x;
  const y = at?.y;
  useLayoutEffect(() => {
    const el = ref.current!;
    if (x === undefined || y === undefined) return;
    // 界面缩放开着时，鼠标坐标和 CSS 像素差一个倍数，量一次就知道
    el.style.left = "100px";
    el.style.top = "0px";
    const scale = el.getBoundingClientRect().left / 100 || 1;
    const { width, height } = el.getBoundingClientRect();
    const left = Math.max(4, Math.min(x, window.innerWidth - width - 4));
    // 下面放不下就向上展开
    const top = y + height + 4 <= window.innerHeight ? y : Math.max(4, y - height);
    el.style.left = left / scale + "px";
    el.style.top = top / scale + "px";
  }, [x, y]);

  useEffect(() => {
    // 捕获阶段监听：打开菜单的那次点击已经走过这一段，不会一打开就被自己关掉
    const outside = (e: Event) => {
      const el = ref.current;
      const zone = x === undefined ? el?.parentElement : el;
      if (!zone?.contains(e.target as Node)) close.current();
    };
    // Esc 也在窗口上接：焦点被别处抢走时照样关得掉
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", esc, true);
    };
  }, [x]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const items = [...ref.current!.querySelectorAll<HTMLElement>("button")];
    const i = items.indexOf(document.activeElement as HTMLElement);
    let next: number;
    if (e.key === "ArrowDown") next = i + 1;
    else if (e.key === "ArrowUp") next = i < 0 ? items.length - 1 : i - 1;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else {
      if (e.key === "Tab" && !e.ctrlKey) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
      return;
    }
    e.preventDefault();
    items[(next + items.length) % items.length]?.focus();
  };

  const menu = (
    <div
      ref={ref}
      className={"menu " + className}
      style={{ position: at ? "fixed" : "absolute" }}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onClick={(e) => e.stopPropagation()}
      // 在菜单上再点右键不该冒出另一个菜单
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {children}
    </div>
  );
  return at ? createPortal(menu, document.body) : menu;
}

export function MenuItem({ icon, children, hint, keys, checked, danger, title, onSelect }: {
  icon?: IconName;
  children: ReactNode;
  hint?: ReactNode;
  keys?: string;
  checked?: boolean; // 给了就是单选项，选中的那个用大括号抱住
  danger?: boolean;
  title?: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={"menu-item" + (danger ? " danger" : "") + (checked ? " checked" : "")}
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      aria-checked={checked}
      tabIndex={-1}
      title={title}
      // 高亮只跟焦点走，鼠标和方向键就不会各亮一行
      onMouseMove={(e) => e.currentTarget.focus()}
      onClick={onSelect}
    >
      {checked && <BraceMark side="left" />}
      <span className="menu-icon">{icon && <Icon name={icon} size={15} />}</span>
      <span className="menu-text">{children}</span>
      {hint !== undefined && <span className="menu-hint">{hint}</span>}
      {keys && <Kbd keys={keys} />}
      {checked && <BraceMark side="right" />}
    </button>
  );
}

export function MenuSep() {
  return <div className="menu-sep" role="separator" />;
}
