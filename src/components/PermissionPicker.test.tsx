import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import PermissionPicker from "./PermissionPicker";

it("ticks the boxes that match the mode and flips one bit per click", () => {
  const onChange = vi.fn();
  render(<PermissionPicker value="644" onChange={onChange} zh={false} />);
  expect((screen.getByLabelText("Owner Write") as HTMLInputElement).checked).toBe(true);
  expect((screen.getByLabelText("Group Write") as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByLabelText("Owner Run"));
  expect(onChange).toHaveBeenLastCalledWith("744");
  fireEvent.click(screen.getByLabelText("Others Read"));
  expect(onChange).toHaveBeenLastCalledWith("640");
});

it("applies a preset and shows custom for anything else", () => {
  const onChange = vi.fn();
  const { rerender } = render(<PermissionPicker value="640" onChange={onChange} zh={false} />);
  const select = screen.getByLabelText("Common permissions") as HTMLSelectElement;
  expect(select.value).toBe("");
  fireEvent.change(select, { target: { value: "755" } });
  expect(onChange).toHaveBeenLastCalledWith("755");
  rerender(<PermissionPicker value="755" onChange={onChange} zh={false} />);
  expect(select.value).toBe("755");
});
