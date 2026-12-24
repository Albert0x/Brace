import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { execute, metrics, transfer } from "./remoteTasks";
import ServerPanel from "./ServerPanel";

vi.mock("./remoteTasks", async importOriginal => ({
  ...(await importOriginal<typeof import("./remoteTasks")>()),
  execute: vi.fn(async () => "Linux\n2\n123 MiB\n50%\n1%\n0 KiB/s"),
  transfer: vi.fn(async () => undefined),
}));

const props = {id:"server-a",target:"dev@host",address:"dev@host",env:"",dir:"/srv/site",visible:true,close:vi.fn()};
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("does not start work until the user confirms the exact deployment", async()=>{
  localStorage.setItem("brace-project:dev@host",JSON.stringify({
    kind:"static",local:"D:/demo",root:"/srv/site",health:"",service:"",
  }));
  render(<ServerPanel {...props} />);
  fireEvent.click(screen.getByText("Deploy"));
  fireEvent.click(screen.getByText("Preview deployment"));
  expect(screen.getByText(/D:\/demo →/).textContent).toContain("/srv/site/releases/");
  expect(transfer).not.toHaveBeenCalled();
  expect(execute).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Cancel"));
  expect(transfer).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Preview deployment"));
  fireEvent.click(screen.getByText("Run"));
  await screen.findByText("Done");
  expect(transfer).toHaveBeenCalledWith("server-a",expect.any(String),
    expect.objectContaining({direction:"release",local:"D:/demo"}),expect.any(Function));
  expect(execute).toHaveBeenLastCalledWith("server-a",expect.stringContaining("switch"),expect.any(Function),true);
});

it("does not activate a failed upload",async()=>{
  localStorage.setItem("brace-project:dev@host",JSON.stringify({local:"D:/demo",root:"/srv/site"}));
  vi.mocked(transfer).mockRejectedValueOnce(new Error("transfer interrupted"));
  render(<ServerPanel {...props} />);
  fireEvent.click(screen.getByText("Deploy"));
  fireEvent.click(screen.getByText("Preview deployment"));
  fireEvent.click(screen.getByText("Run"));
  await waitFor(()=>expect(screen.getByRole("status").textContent).toContain("interrupted"));
  expect(execute).toHaveBeenCalledTimes(2);
});

it("marks the live release and only offers rollback for the others",async()=>{
  localStorage.setItem("brace-project:dev@host",JSON.stringify({kind:"static",root:"/srv/site"}));
  render(<ServerPanel {...props} />);
  fireEvent.click(screen.getByText("Deploy"));
  vi.mocked(execute).mockResolvedValueOnce("releases/v1700000000002\nv1700000000001\nv1700000000002\n");
  fireEvent.click(screen.getByText("Releases"));
  await screen.findByText("Current");
  expect(screen.getAllByText("Roll back")).toHaveLength(1);
  fireEvent.click(screen.getByText("Roll back"));
  expect(screen.getByText(/next=releases/).textContent).toContain("next=releases/v1700000000001");
  expect(transfer).not.toHaveBeenCalled();
});

it("stops monitoring a background tab",async()=>{
  vi.useFakeTimers();
  const view=render(<ServerPanel {...props} />);
  await act(async()=>{await vi.advanceTimersByTimeAsync(5100);});
  expect(execute).toHaveBeenCalledWith("server-a",metrics);
  expect(execute).toHaveBeenCalledTimes(2);
  view.rerender(<ServerPanel {...props} visible={false} />);
  await act(async()=>{await vi.advanceTimersByTimeAsync(20000);});
  expect(execute).toHaveBeenCalledTimes(2);
});
