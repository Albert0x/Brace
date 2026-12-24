// 应用内的确认框，代替 window.confirm：原生框样式突兀，还会卡住整个界面（包括传输进度）。
// 界面由 Overlay.tsx 里的 ConfirmHost 画，这里只管「谁在问、答案给谁」
export interface ConfirmOptions {
  title: string;
  body?: string;
  action: string; // 确认按钮上的字，写清楚会发生什么，不用「确定」
  danger?: boolean;
}

export interface ConfirmRequest extends ConfirmOptions {
  done: (ok: boolean) => void;
}

let show: ((r: ConfirmRequest | null) => void) | null = null;
let pending: ConfirmRequest | null = null;

export function setConfirmHost(fn: typeof show) {
  show = fn;
  // 界面没了就当作取消，别让调用方一直等着
  if (!fn) pending?.done(false);
}

export function askConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    // 没有界面可问就当作没同意
    if (!show) return resolve(false);
    pending?.done(false);
    pending = {
      ...options,
      done: (ok) => {
        pending = null;
        show?.(null);
        resolve(ok);
      },
    };
    show(pending);
  });
}
