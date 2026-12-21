import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import AiDraftPanel from "./AiDraftPanel";
import { destinationHost, draftShell } from "./aiDraft";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mocked = vi.mocked(invoke);

const DEST: [string, string] = ["https://api.deepseek.com/v1/chat/completions", "deepseek-chat"];
const route = (draft: unknown) =>
  mocked.mockImplementation(async (cmd: string) => {
    if (cmd === "ai_destination") return DEST;
    if (cmd === "ai_draft_command") return draft;
    throw new Error("unexpected " + cmd);
  });

afterEach(() => vi.clearAllMocks());

describe("draftShell", () => {
  it("maps tab shell types to draft targets", () => {
    expect(draftShell("cmd")).toBe("cmd");
    expect(draftShell("bash")).toBe("bash");
    expect(draftShell("workspace")).toBe("remote");
    expect(draftShell("ssh")).toBe("remote");
    // Windows 上 default 是 PowerShell，绝不能当 POSIX
    expect(draftShell("default")).toBe("powershell");
    expect(draftShell(undefined)).toBe("powershell");
  });
  it("shows only the host of the destination", () => {
    expect(destinationHost(DEST[0])).toBe("api.deepseek.com");
  });
});

describe("AiDraftPanel", () => {
  it("sends the confirmed destination and inserts only on a second Enter", async () => {
    route({ command: "Get-ChildItem -File", explanation: "lists files", risky: false });
    const onInsert = vi.fn(async () => true);
    const onClose = vi.fn();
    render(<AiDraftPanel shellType="powershell" onInsert={onInsert} onClose={onClose} onSetup={vi.fn()} />);
    await screen.findByText(/deepseek-chat · api\.deepseek\.com/);

    const input = screen.getByPlaceholderText(/Describe what you want/);
    fireEvent.change(input, { target: { value: "list files" } });
    fireEvent.keyDown(input, { key: "Enter" });

    const cmd = await screen.findByDisplayValue("Get-ChildItem -File");
    expect(mocked).toHaveBeenCalledWith("ai_draft_command", {
      url: DEST[0],
      model: DEST[1],
      shell: "powershell",
      prompt: "list files",
    });
    expect(onInsert).not.toHaveBeenCalled();

    // 用户可以先改再插
    fireEvent.change(cmd, { target: { value: "Get-ChildItem -File -Force" } });
    fireEvent.keyDown(cmd, { key: "Enter" });
    await waitFor(() => expect(onInsert).toHaveBeenCalledWith("Get-ChildItem -File -Force"));
    expect(onClose).toHaveBeenCalled();
  });

  it("flags risky drafts", async () => {
    route({ command: "rm -rf build", explanation: "", risky: true });
    render(<AiDraftPanel shellType="workspace" onInsert={vi.fn()} onClose={vi.fn()} onSetup={vi.fn()} />);
    await screen.findByText(/api\.deepseek\.com/);
    const input = screen.getByPlaceholderText(/Describe what you want/);
    fireEvent.change(input, { target: { value: "clean build" } });
    fireEvent.click(screen.getByText("Draft"));
    expect(await screen.findByText(/changes or deletes something/)).toBeTruthy();
    expect(screen.getByDisplayValue("rm -rf build").className).toContain("risky");
  });

  it("explains setup when the profile has no AI settings", async () => {
    mocked.mockRejectedValue("OPENAI_API_KEY");
    render(<AiDraftPanel shellType="cmd" onInsert={vi.fn()} onClose={vi.fn()} onSetup={vi.fn()} />);
    expect(await screen.findByText(/Set OPENAI_API_KEY/)).toBeTruthy();
    expect(screen.getByText("Draft").closest("button")?.disabled).toBe(true);
  });

  it("takes the user to the profiles page when AI is not set up", async () => {
    mocked.mockRejectedValue("OPENAI_API_KEY");
    const onSetup = vi.fn();
    render(<AiDraftPanel shellType="cmd" onInsert={vi.fn()} onClose={vi.fn()} onSetup={onSetup} />);
    fireEvent.click(await screen.findByText("Open profiles"));
    expect(onSetup).toHaveBeenCalled();
  });

  it("tells the user when a multi-line draft went to the clipboard", async () => {
    route({ command: "a\nb", explanation: "", risky: false });
    const onClose = vi.fn();
    render(<AiDraftPanel shellType="cmd" onInsert={vi.fn(async () => false)} onClose={onClose} onSetup={vi.fn()} />);
    await screen.findByText(/api\.deepseek\.com/);
    const input = screen.getByPlaceholderText(/Describe what you want/);
    fireEvent.change(input, { target: { value: "two lines" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByText(/a\s*b/, { selector: "textarea" });
    fireEvent.click(screen.getByText("Insert"));
    expect(await screen.findByText(/copied to the clipboard/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });
});
