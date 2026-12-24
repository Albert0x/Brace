import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import App from "./App";

vi.mock("./components/TerminalView", () => ({ default: () => null }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn((command: string) =>
    command === "db_load"
      ? Promise.resolve({ connections: [], queries: [] })
      : command.startsWith("list_") ? Promise.resolve([]) : Promise.reject(new Error("not mocked"))),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

const tab = (shellType: string, name: string) => ({ cwd: "", shellPath: "", shellType, args: [name + "-id", "", name] });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem("ht-welcomed", "1");
  localStorage.setItem("ht-lang", "en");
  // jsdom 没有 matchMedia
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
});

// 远程文件面板是 portal 进侧栏容器的。容器节点要是被占位提示复用，
// React 移除面板时会找不到节点，整个界面跟着卸载成空白
it.each(["db", "ssh"])("keeps the window alive when switching from an SSH workspace to a %s tab", async (type) => {
  localStorage.setItem("brace-session", JSON.stringify({ tabs: [tab("workspace", "server"), tab(type, "other")], activeIndex: 0 }));
  const { container } = render(<App />);
  await screen.findByText("Connect to browse remote files.");
  const [first, second] = container.querySelectorAll<HTMLElement>(".tab");
  await act(async () => void fireEvent.click(second));
  await waitFor(() => expect(container.querySelector(".tab.active")).toBe(second));
  await act(async () => void fireEvent.click(first));
  expect(await screen.findByText("Connect to browse remote files.")).toBeTruthy();
});
