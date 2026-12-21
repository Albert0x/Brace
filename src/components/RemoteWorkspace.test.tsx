import { expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import RemoteWorkspace from "./RemoteWorkspace";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./TerminalView", () => ({ default: () => null }));

function mount() {
  const api = vi.mocked(invoke);
  api.mockReset();
  render(<RemoteWorkspace sessionId="tab" active sidebar={null} initialCwd=""
    shellPath="" shellType="workspace" args={["server","Demo"]} termTheme={{}}
    cursorBlink={false} fontSize={14} scrollback={1000} webgl={false} debugInput={false}
    onCwd={vi.fn()} onExit={vi.fn()} onRestarted={vi.fn()} onRegisterSearch={vi.fn()}
    onUnregisterSearch={vi.fn()} onRegisterInsert={vi.fn()} />);
  return api;
}

it("requires fingerprint confirmation and clears the password after a failed login", async () => {
  const api = mount();
  api.mockResolvedValueOnce({host:"example.org", user:"dev", port:22, fingerprint:"SHA256:test", trusted:false, keyPath:""});
  fireEvent.click(screen.getByText("Test connection"));
  const password = await screen.findByLabelText("Password") as HTMLInputElement;
  const connect = screen.getByText("Connect") as HTMLButtonElement;
  expect(connect.disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.change(password,{target:{value:crypto.randomUUID()}});
  api.mockRejectedValueOnce("auth");
  fireEvent.click(connect);
  await screen.findByRole("alert");
  expect(password.value).toBe("");
  expect(api).toHaveBeenCalledTimes(2);
  expect(localStorage.length).toBe(0);
});

it("does not offer authentication for a changed key", async () => {
  const api = mount();
  api.mockRejectedValueOnce("changedKey");
  fireEvent.click(screen.getByText("Test connection"));
  expect((await screen.findByRole("alert")).textContent).toContain("blocked");
  expect(screen.queryByLabelText("Password")).toBeNull();
});
