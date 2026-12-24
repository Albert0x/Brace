import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { invoke } from "@tauri-apps/api/core";
import RemoteFiles from "./RemoteFiles";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function setup() {
  const api = vi.mocked(invoke);
  api.mockReset();
  api.mockResolvedValueOnce({
    dir: "/srv",
    entries: [{ name: "a.txt", file: true, dir: false, size: 5 }],
  });
  const props = { tabId:"tab", id:"conn", target:"test", address:"dev@test", env:"", offline:false, sidebar:document.body };
  const view = render(<RemoteFiles {...props} />);
  return { api, props, view };
}

describe("remote workspace", () => {
  it("requires confirmation and sends deletion only to the selected connection", async () => {
    const { api } = setup();
    fireEvent.click(await screen.findByText("a.txt"));
    fireEvent.click(screen.getByText("Delete permanently"));
    expect(screen.getByText("/srv/a.txt")).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(1);
    api.mockResolvedValueOnce(true).mockResolvedValueOnce({ dir:"/srv", entries:[] });
    fireEvent.click(within(screen.getByText("/srv/a.txt").closest("form")!).getByRole("button",{name:"Delete permanently"}));
    await screen.findByText("Empty folder");
    expect(api).toHaveBeenNthCalledWith(2,"remote_files",{
      id:"conn", path:"/srv/a.txt", action:{op:"delete"},
    });
  });

  it("uses the parent row to go up and shows readable sizes", async () => {
    const { api } = setup();
    await screen.findByText("5 B");
    api.mockResolvedValueOnce({ dir:"/", entries:[] });
    fireEvent.click(screen.getByText(".."));
    await screen.findByText("Empty folder");
    expect(api).toHaveBeenLastCalledWith("remote_files",{id:"conn",path:"/",action:{op:"list"}});
    expect(screen.queryByText("..")).toBeNull();
  });

  it("closes only this connection from the toolbar", async () => {
    const { api } = setup();
    await screen.findByText("a.txt");
    api.mockResolvedValueOnce(undefined);
    fireEvent.click(screen.getByText("Disconnect"));
    expect(api).toHaveBeenLastCalledWith("remote_close",{id:"conn"});
  });

  it("preserves the draft across tab changes and a failed optimistic save", async () => {
    const { api, props, view } = setup();
    api.mockResolvedValueOnce("hello");
    fireEvent.doubleClick(await screen.findByText("a.txt"));
    fireEvent.change(await screen.findByDisplayValue("hello"),{target:{value:"new"}});
    view.rerender(<RemoteFiles {...props} sidebar={null} />);
    expect(screen.queryByDisplayValue("new")).toBeNull();
    view.rerender(<RemoteFiles {...props} />);
    api.mockRejectedValueOnce("conflict");
    fireEvent.keyDown(screen.getByDisplayValue("new"),{ctrlKey:true,code:"KeyS"});
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Remote content changed"));
    expect(screen.getByDisplayValue("new")).toBeTruthy();
    expect(api).toHaveBeenLastCalledWith("remote_files",{
      id:"conn", path:"/srv/a.txt", action:{op:"save",original:"hello",text:"new"},
    });
  });
});
