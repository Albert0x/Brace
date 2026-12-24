import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import SshPanel from "./SshPanel";
import { groupSessions } from "./sshView";
import type { SshSession } from "../hooks/useSshSessions";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mocked = vi.mocked(invoke);
afterEach(() => vi.clearAllMocks());

const session = (id: string, extra: Partial<SshSession> = {}): SshSession => ({
  id, name: id, host: id + ".test", port: 0, user: "dev", keyPath: "", note: "", ...extra,
});

describe("groupSessions", () => {
  it("收藏在前、未分组垫底，组内最近连过的在前", () => {
    const list = [
      session("loose"),
      session("old", { group: "shop" }),
      session("new", { group: "shop" }),
      session("fav", { group: "shop", favorite: true }),
      session("ci", { group: "infra" }),
    ];
    const recent = (id: string) => (id === "new" ? 5 : 0);
    expect(groupSessions(list, "", recent).map((g) => [g.kind, g.name, g.items.map((s) => s.id)])).toEqual([
      ["favorite", "", ["fav"]],
      ["group", "infra", ["ci"]],
      ["group", "shop", ["new", "old"]],
      ["ungrouped", "", ["loose"]],
    ]);
    expect(groupSessions(list, "SHOP", recent)).toHaveLength(2);
  });
});

describe("SshPanel", () => {
  const setup = (sessions = [session("web")]) => {
    const props = {
      visible: true, main: document.body, sessions, clientPath: null, onChanged: vi.fn(), onConnect: vi.fn(),
    };
    return { props, ...render(<SshPanel {...props} />) };
  };
  const row = (name: RegExp) => screen.getByRole("button", { name });

  it("点开编辑，未保存时不能打开工作区；切页回来修改还在", async () => {
    const { props, rerender } = setup();
    fireEvent.click(row(/dev@web\.test/));
    fireEvent.change(screen.getByLabelText("Host"), { target: { value: "new.test" } });
    expect((screen.getByRole("button", { name: "Open workspace" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<SshPanel {...props} visible={false} />);
    expect(screen.queryByLabelText("Host")).toBeNull();
    rerender(<SshPanel {...props} />);
    expect((screen.getByLabelText("Host") as HTMLInputElement).value).toBe("new.test");
    mocked.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(props.onChanged).toHaveBeenCalled());
    expect(mocked).toHaveBeenCalledWith("save_ssh_sessions", {
      store: { sessions: [expect.objectContaining({ id: "web", host: "new.test" })] },
    });
  });

  it("删除要点两次，表单关掉后仍能保存或放弃", () => {
    setup();
    fireEvent.click(row(/dev@web\.test/));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(row(/dev@web\.test/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Click again to delete" }));
    expect(screen.queryByText("dev@web.test")).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(mocked).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(row(/dev@web\.test/)).toBeTruthy();
  });

  it("双击已保存的会话直接打开工作区", () => {
    const { props } = setup();
    fireEvent.doubleClick(row(/dev@web\.test/));
    expect(props.onConnect).toHaveBeenCalledWith(expect.objectContaining({ id: "web" }));
  });
});
