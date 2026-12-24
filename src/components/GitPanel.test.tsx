import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import GitPanel from "./GitPanel";
import type { GitStatus } from "./FileTree";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mocked = vi.mocked(invoke);
afterEach(() => vi.clearAllMocks());

const status = (...names: string[]): GitStatus => ({
  isRepo: true,
  branch: "main",
  changedCount: names.length,
  files: Object.fromEntries(names.map((n) => ["D:\\repo\\" + n, "M"])),
});
const panel = (gitStatus: GitStatus, extra: Partial<Parameters<typeof GitPanel>[0]> = {}) => (
  <GitPanel
    visible
    main={document.body}
    cwd="D:\repo"
    gitStatus={gitStatus}
    stale={false}
    commitTypes={["feat", "fix"]}
    onRefresh={() => {}}
    {...extra}
  />
);
const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
const typeMessage = () =>
  fireEvent.change(screen.getByLabelText(/Commit message/), { target: { value: "msg" } });
const commitButton = () => screen.getByRole("button", { name: "Commit" }) as HTMLButtonElement;

describe("GitPanel", () => {
  it("默认全选，新冒出来的改动也算在内", async () => {
    mocked.mockResolvedValue({ committed: true, pushed: false, pushError: null });
    const { rerender } = render(panel(status("a.ts")));
    rerender(panel(status("a.ts", "b.ts")));
    typeMessage();
    fireEvent.click(commitButton());
    await waitFor(() =>
      expect(mocked).toHaveBeenCalledWith(
        "git_commit",
        expect.objectContaining({ all: true, push: false, paths: ["D:\\repo\\a.ts", "D:\\repo\\b.ts"] }),
      ),
    );
  });

  it("挑过文件之后，新改动不会混进来，已消失的也不会提交", async () => {
    mocked.mockResolvedValue({ committed: true, pushed: false, pushError: null });
    const { rerender } = render(panel(status("a.ts", "b.ts", "c.ts")));
    fireEvent.click(box("b.ts"));
    rerender(panel(status("a.ts", "b.ts", "new.ts")));
    expect(box("a.ts").checked).toBe(true);
    expect(box("new.ts").checked).toBe(false);
    typeMessage();
    fireEvent.click(commitButton());
    await waitFor(() =>
      expect(mocked).toHaveBeenCalledWith(
        "git_commit",
        expect.objectContaining({ all: false, paths: ["D:\\repo\\a.ts"] }),
      ),
    );
  });

  it("状态还是上一个目录的时候不许提交", () => {
    render(panel(status("a.ts"), { stale: true }));
    typeMessage();
    expect(commitButton().disabled).toBe(true);
  });

  it("点文件看 diff，再点一次收起；切到别的页时 diff 一起隐藏，信息还在", async () => {
    mocked.mockResolvedValue("@@ -1 +1 @@\n-old line\n+new line\n");
    const files = status("a.ts");
    const { rerender } = render(panel(files));
    typeMessage();
    const file = screen.getByRole("button", { name: "a.ts" });
    fireEvent.click(file);
    expect(await screen.findByText("new line")).toBeTruthy();
    rerender(panel(files, { visible: false }));
    expect(screen.queryByText("new line")).toBeNull();
    rerender(panel(files));
    expect((screen.getByLabelText(/Commit message/) as HTMLTextAreaElement).value).toBe("msg");
    fireEvent.click(screen.getByRole("button", { name: "a.ts" }));
    expect(screen.queryByText("new line")).toBeNull();
  });
});
