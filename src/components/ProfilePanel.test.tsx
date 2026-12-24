import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import ProfilePanel from "./ProfilePanel";
import type { ProfileStore } from "../hooks/useProfiles";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const mocked = vi.mocked(invoke);
afterEach(() => vi.clearAllMocks());

const store = (activeId = "a"): ProfileStore => ({
  activeId,
  encryptionAvailable: true,
  profiles: [
    { id: "a", name: "Relay", vars: [
      { key: "API_TOKEN", value: "", secret: true, hasValue: true },
      { key: "BASE_URL", value: "https://a.test", secret: false, hasValue: true },
    ] },
    { id: "b", name: "Proxy", vars: [] },
  ],
});

const setup = () => {
  mocked.mockResolvedValue(undefined);
  const props = {
    visible: true, main: document.body, incoming: store(),
    onChanged: vi.fn(), onSwitch: vi.fn(), onClose: vi.fn(),
  };
  return { props, ...render(<ProfilePanel {...props} />) };
};
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const saved = () => (mocked.mock.calls.find((c) => c[0] === "save_profiles")![1] as { store: ProfileStore }).store;

describe("ProfilePanel", () => {
  it("没动过的密钥保存时传 null，改名后按清空处理", async () => {
    const { props, unmount } = setup();
    fireEvent.change(screen.getByLabelText("Value of BASE_URL"), { target: { value: "https://b.test" } });
    fireEvent.click(button("Save"));
    await waitFor(() => expect(props.onChanged).toHaveBeenCalled());
    expect(saved().profiles[0].vars).toEqual([
      { key: "API_TOKEN", value: null, secret: true },
      { key: "BASE_URL", value: "https://b.test", secret: false },
    ]);
    unmount();
    mocked.mockClear();

    setup();
    fireEvent.change(screen.getAllByLabelText("Variable name")[0], { target: { value: "OTHER_TOKEN" } });
    fireEvent.click(button("Save"));
    await waitFor(() => expect(mocked).toHaveBeenCalled());
    expect(saved().profiles[0].vars[0]).toEqual({ key: "OTHER_TOKEN", value: "", secret: true });
  });

  it("切页回来修改还在；期间状态栏切了组，保存时不会切回去", async () => {
    const { props, rerender } = setup();
    fireEvent.change(screen.getByLabelText("Profile name"), { target: { value: "Renamed" } });
    rerender(<ProfilePanel {...props} visible={false} />);
    expect(screen.queryByLabelText("Profile name")).toBeNull();
    rerender(<ProfilePanel {...props} incoming={store("b")} />);
    // 重新显示时仍停在正在改的那组，而不是跳到新的当前组
    expect((screen.getByLabelText("Profile name") as HTMLInputElement).value).toBe("Renamed");
    fireEvent.click(button("Save"));
    await waitFor(() => expect(mocked).toHaveBeenCalled());
    expect(saved().activeId).toBe("b");
    expect(saved().profiles[0].name).toBe("Renamed");
  });

  it("删除要点两次，删掉使用中的组会一并取消使用", async () => {
    setup();
    fireEvent.click(button("Delete profile"));
    // 换一组再回来，确认状态要作废
    fireEvent.click(button(/ProxyVariables/));
    fireEvent.click(button(/RelayVariables/));
    fireEvent.click(button("Delete profile"));
    expect(mocked).not.toHaveBeenCalled();
    fireEvent.click(button("Click again to delete"));
    await waitFor(() => expect(mocked).toHaveBeenCalled());
    expect(saved()).toMatchObject({ activeId: "", profiles: [{ id: "b" }] });
  });

  it("变量重名时拦下不保存；保存失败时修改不丢", async () => {
    setup();
    const names = screen.getAllByLabelText("Variable name");
    fireEvent.change(names[1], { target: { value: "api_token" } });
    fireEvent.click(button("Save"));
    expect(screen.getByRole("alert").textContent).toContain("api_token");
    expect(mocked).not.toHaveBeenCalled();
    fireEvent.change(names[1], { target: { value: "URL2" } });
    mocked.mockRejectedValue("disk full");
    fireEvent.click(button("Save"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("disk full"));
    expect(screen.getByDisplayValue("URL2")).toBeTruthy();
    expect(button("Save").disabled).toBe(false);
  });

  it("有未保存的修改时不能切换使用中的组", () => {
    const { props } = setup();
    fireEvent.click(button(/ProxyVariables/));
    fireEvent.click(button("Use"));
    expect(props.onSwitch).toHaveBeenCalledWith("b");
    fireEvent.click(button("Add variable"));
    expect(button("Use").disabled).toBe(true);
    fireEvent.click(button("Discard"));
    expect(button("Use").disabled).toBe(false);
  });
});
