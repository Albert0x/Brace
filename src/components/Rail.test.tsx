import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import Rail from "./Rail";

describe("Rail", () => {
  it("标出打开的入口，点击时回传对应的 key", () => {
    const onSelect = vi.fn();
    render(<Rail active={["files"]} disabled={[]} onSelect={onSelect} />);
    expect(screen.getByRole("button", { name: "Files" }).getAttribute("aria-pressed")).toBe("true");
    const ssh = screen.getByRole("button", { name: "SSH" });
    expect(ssh.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(ssh);
    expect(onSelect).toHaveBeenCalledWith("ssh");
  });

  it("禁用的入口点了没反应", () => {
    const onSelect = vi.fn();
    render(<Rail active={[]} disabled={["git"]} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "Commit" }));
    expect(onSelect).not.toHaveBeenCalled();
  });
});
