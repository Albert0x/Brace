import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import HistoryPanel from "./HistoryPanel";
import { HISTORY_CHANGED } from "./historyView";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mocked = vi.mocked(invoke);
afterEach(() => vi.clearAllMocks());

const entry = (id: number, command: string) => ({
  id, command, exitCode: 0, cwd: "D:\\work\\atlas", shellType: "bash", at: Date.now(), favorite: false,
});

describe("HistoryPanel", () => {
  it("终端跑完新命令后自动刷新列表", async () => {
    mocked.mockResolvedValue([entry(1, "git status")]);
    render(<HistoryPanel shellType="bash" focusKey={1} onInsert={async () => true} onClose={() => {}} />);
    await screen.findByText("git status");
    mocked.mockResolvedValue([entry(2, "pnpm test"), entry(1, "git status")]);
    act(() => void window.dispatchEvent(new Event(HISTORY_CHANGED)));
    expect(await screen.findByText("pnpm test")).toBeTruthy();
  });

  it("插入命令后面板保持打开；插不进去时说明已复制", async () => {
    mocked.mockResolvedValue([entry(1, "git status")]);
    const onInsert = vi.fn(async () => false);
    const onClose = vi.fn();
    render(<HistoryPanel shellType="bash" focusKey={1} onInsert={onInsert} onClose={onClose} />);
    await screen.findByText("git status");
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    await waitFor(() => expect(onInsert).toHaveBeenCalledWith("git status"));
    expect(await screen.findByText(/copied to the clipboard/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Esc 关闭后焦点回到打开前的位置", async () => {
    mocked.mockResolvedValue([entry(1, "git status")]);
    const terminal = document.body.appendChild(document.createElement("textarea"));
    terminal.focus();
    const onClose = vi.fn();
    render(<HistoryPanel shellType="bash" focusKey={1} onInsert={async () => true} onClose={onClose} />);
    await screen.findByText("git status");
    const search = screen.getByLabelText("Search commands…");
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    expect(document.activeElement).toBe(terminal);
    terminal.remove();
  });
});
