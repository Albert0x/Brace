import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import DbPanel from "./DbPanel";
import { emptyConnection } from "../hooks/useDatabases";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mocked = vi.mocked(invoke);
afterEach(() => vi.clearAllMocks());

const shop = { ...emptyConnection(), id: "a", name: "shop", readOnly: false };
const session = { id: "s1", name: "bastion", host: "b.test", port: 0, user: "dev", keyPath: "", note: "" };
const setup = (extra = {}) => {
  const props = {
    visible: true, main: document.body, connections: [shop], loadError: "", sshSessions: [session], onChanged: vi.fn(), onOpen: vi.fn(), ...extra,
  };
  return { props, ...render(<DbPanel {...props} />) };
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("DbPanel", () => {
  it("编辑后保存，密码不进配置，只随打开传出去", async () => {
    const { props } = setup();
    fireEvent.click(button(/^shop/));
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "hunter2" } });
    fireEvent.click(button("Production"));
    fireEvent.click(button("Connect through an SSH tunnel"));
    expect(button("Open").disabled).toBe(true);
    // 标成生产库会顺手打开只读
    expect(button("Read-only").getAttribute("aria-pressed")).toBe("true");
    mocked.mockResolvedValueOnce(undefined);
    fireEvent.click(button("Save"));
    await waitFor(() => expect(button("Open").disabled).toBe(false));
    expect(mocked).toHaveBeenCalledWith("db_save_connections", {
      connections: [expect.objectContaining({ id: "a", environment: "production", readOnly: true, sshSession: "s1" })],
    });
    expect(JSON.stringify(mocked.mock.calls)).not.toContain("hunter2");
    fireEvent.click(button("Open"));
    expect(props.onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), "hunter2");
  });

  it("测试连接用还没保存的内容，结果写在页面上", async () => {
    setup();
    fireEvent.click(button(/^shop/));
    fireEvent.change(screen.getByLabelText("Host"), { target: { value: "10.0.0.9" } });
    mocked.mockResolvedValueOnce({ version: "PostgreSQL 16" });
    fireEvent.click(button("Test connection"));
    await screen.findByText("Connected: PostgreSQL 16");
    expect(mocked).toHaveBeenCalledWith("db_test", { connection: expect.objectContaining({ host: "10.0.0.9" }), password: "" });
    mocked.mockRejectedValueOnce("sshNeeded");
    fireEvent.click(button("Test connection"));
    expect((await screen.findByRole("alert")).textContent).toContain("Sign in to the SSH server first");
  });

  it("SQLite 只要文件；没填完不能保存", async () => {
    setup();
    fireEvent.click(button(/^shop/));
    fireEvent.click(button("SQLite"));
    expect(screen.queryByLabelText("Host")).toBeNull();
    fireEvent.click(button("Save"));
    expect((await screen.findByRole("alert")).textContent).toContain("choose a file");
    mocked.mockResolvedValueOnce("D:\\x.db");
    fireEvent.click(button("Browse"));
    await waitFor(() => expect((screen.getByLabelText("Database file") as HTMLInputElement).value).toBe("D:\\x.db"));
  });

  it("配置文件读不出来时不让新建，免得覆盖", () => {
    setup({ connections: [], loadError: "databases.json: EOF" });
    expect(screen.getByRole("alert").textContent).toContain("databases.json: EOF");
    expect(button("New connection").disabled).toBe(true);
  });
});
