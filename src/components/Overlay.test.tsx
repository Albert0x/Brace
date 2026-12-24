import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import FileTree from "./FileTree";
import { askConfirm } from "./confirm";
import { ConfirmHost, Dialog, Menu, MenuItem } from "./Overlay";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
const mocked = vi.mocked(invoke);
afterEach(() => vi.clearAllMocks());
const key = (k: string, extra = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...extra });

describe("Menu", () => {
  const Demo = ({ onPick }: { onPick: (n: string) => void }) => {
    const [open, setOpen] = useState(false);
    return (
      <>
        <div>
          <button onClick={() => setOpen((v) => !v)}>trigger</button>
          {open && (
            <Menu label="m" onClose={() => setOpen(false)}>
              <MenuItem onSelect={() => onPick("a")}>A</MenuItem>
              <MenuItem checked onSelect={() => onPick("b")}>B</MenuItem>
            </Menu>
          )}
        </div>
        <p>outside</p>
      </>
    );
  };
  it("方向键循环选择，Esc 关闭并把焦点还回去", () => {
    render(<Demo onPick={vi.fn()} />);
    const trigger = screen.getByText("trigger");
    trigger.focus();
    fireEvent.click(trigger);
    key("ArrowDown");
    expect(document.activeElement?.textContent).toBe("A");
    key("ArrowUp");
    expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "B" }));
    key("Escape");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it("再点触发按钮是收起，点外面也收起", () => {
    render(<Demo onPick={vi.fn()} />);
    const trigger = screen.getByText("trigger");
    const press = (el: HTMLElement) => { fireEvent.pointerDown(el); fireEvent.click(el); };
    press(trigger);
    expect(screen.getByRole("menu")).toBeTruthy();
    press(trigger);
    expect(screen.queryByRole("menu")).toBeNull();
    press(trigger);
    press(screen.getByText("outside"));
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

describe("Dialog", () => {
  it("Tab 在弹窗里打转；选字时的 Esc 不关弹窗", () => {
    const onClose = vi.fn();
    render(<Dialog title="d" icon="file" onClose={onClose} actions={<><button>one</button><button data-autofocus>two</button></>} />);
    expect(document.activeElement?.textContent).toBe("two");
    key("Tab");
    expect(document.activeElement?.textContent).toBe("one");
    key("Tab", { shiftKey: true });
    expect(document.activeElement?.textContent).toBe("two");
    key("Escape", { isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    key("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("askConfirm", () => {
  it("没有界面时当作没同意；危险操作默认停在取消上", async () => {
    expect(await askConfirm({ title: "x", action: "go" })).toBe(false);
    render(<ConfirmHost />);
    const first = askConfirm({ title: "Close?", action: "Discard", danger: true });
    await screen.findByRole("alertdialog", { name: "Close?" });
    // 弹窗出现和拿到焦点之间隔着一次 effect
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Cancel"));
    key("Escape");
    expect(await first).toBe(false);
    const second = askConfirm({ title: "Upload?", action: "Upload" });
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    expect(await second).toBe(true);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });
});

describe("文件右键", () => {
  it("删除要先确认，失败时对话框留着", async () => {
    mocked.mockImplementation(async (cmd) => {
      if (cmd === "list_dir") return [{ name: "a.txt", path: "D:\\w\\a.txt", is_dir: false, hidden: false }];
      if (cmd === "delete_entry") throw "in use";
    });
    render(
      <FileTree rootPath={"D:\\w"} onOpenDir={vi.fn()} onOpenFile={vi.fn()} onShowInTerminal={vi.fn()}
        showHidden={false} gitStatus={null} gitDeco={false} />,
    );
    fireEvent.contextMenu(await screen.findByText("a.txt"), { clientX: 10, clientY: 10 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(mocked).not.toHaveBeenCalledWith("delete_entry", expect.anything());
    // 弹窗出现和拿到焦点之间隔着一次 effect
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Cancel"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toBe("in use");
    expect(mocked).toHaveBeenCalledWith("delete_entry", { path: "D:\\w\\a.txt" });
  });
});
