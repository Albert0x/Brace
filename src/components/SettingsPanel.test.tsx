import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { check } from "@tauri-apps/plugin-updater";
import SettingsPanel from "./SettingsPanel";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => Promise.resolve("1.2.3") }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn(), revealItemInDir: vi.fn() }));
vi.mock("@tauri-apps/plugin-updater", () => ({ check: vi.fn() }));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: vi.fn() }));
const mocked = vi.mocked(invoke);

const status = { configured: false, occupiedByOther: true, otherCommand: "mine.js", nodeAvailable: true };
beforeEach(() => {
  mocked.mockImplementation((cmd) =>
    Promise.resolve(
      cmd === "statusline_status" ? status
        : cmd === "debug_log_info" ? { path: "C:/log.txt", size: 0, exists: false }
        : cmd === "system_proxy" ? "http://127.0.0.1:7890" : undefined,
    ));
});
afterEach(() => vi.clearAllMocks());

const setup = (extra = {}) => {
  const props = {
    visible: true, main: document.body, onClose: vi.fn(), currentTheme: "ink", onSelectTheme: vi.fn(),
    lightActive: false, bgImage: "", overlay: 0.5, bgError: "", onPickBg: vi.fn(), onClearBg: vi.fn(),
    onOverlay: vi.fn(), appearance: "dark", onAppearance: vi.fn(), uiZoom: 1.45, onUiZoom: vi.fn(),
    showHidden: false, onShowHidden: vi.fn(), gitDeco: true, onGitDeco: vi.fn(), webgl: true, onWebgl: vi.fn(),
    cursorBlink: true, onCursorBlink: vi.fn(), scrollback: 5000, onScrollback: vi.fn(), onShowWelcome: vi.fn(),
    commitTypes: "", onCommitTypes: vi.fn(), debugInput: false, onDebugInput: vi.fn(), ...extra,
  };
  return { props, ...render(<SettingsPanel {...props} />) };
};
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

describe("SettingsPanel", () => {
  it("常规页的开关、外观和缩放都会往外传", () => {
    const { props, rerender } = setup();
    click("Light");
    expect(props.onAppearance).toHaveBeenCalledWith("light");
    click("Show hidden files");
    expect(props.onShowHidden).toHaveBeenCalledWith(true);
    click("Zoom in");
    expect(props.onUiZoom).toHaveBeenCalledWith(1.5);
    rerender(<SettingsPanel {...props} uiZoom={1.5} />);
    expect((screen.getByRole("button", { name: "Zoom in" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("接管别人的 statusLine 之前要确认", async () => {
    setup();
    await screen.findByText(/mine\.js/);
    click("Force takeover");
    expect(mocked).not.toHaveBeenCalledWith("configure_statusline", expect.anything());
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Force takeover" }));
    await waitFor(() =>
      expect(mocked).toHaveBeenCalledWith("configure_statusline", { enable: true, force: true }));
  });

  it("主题页能选主题，浅色外观下说明为什么看不到变化", () => {
    const { props } = setup({ lightActive: true });
    click("Themes");
    expect(screen.getByText(/Light mode is on/)).toBeTruthy();
    click("Nord");
    expect(props.onSelectTheme).toHaveBeenCalledWith(expect.objectContaining({ id: "nord" }));
  });

  it("检查更新带上系统代理，并报告结果", async () => {
    vi.mocked(check).mockResolvedValue(null);
    setup();
    click("About");
    await screen.findByText("Brace 1.2.3");
    click("Check for updates");
    await screen.findByText(/latest version v1\.2\.3/);
    expect(check).toHaveBeenCalledWith({ proxy: "http://127.0.0.1:7890" });
  });
});
