import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { createT, LangContext } from "../i18n";
import ProfileBalance from "./ProfileBalance";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const call = vi.mocked(invoke);
const profile = { id: "p", name: "test", vars: [], deepseekBalance: true };
const result = { is_available: true, balance_infos: [{ currency: "CNY", total_balance: "3.40" }] };
const button = () => screen.getByRole("button");
const check = async () => act(async () => { fireEvent.click(button()); });
afterEach(() => {
  call.mockReset();
  vi.useRealTimers();
});

it("手动查询只提交配置 ID，零余额与多币种保留精度", async () => {
  call.mockResolvedValueOnce({ is_available: false, balance_infos: [
    { currency: "CNY", total_balance: "0.00" }, { currency: "USD", total_balance: "0.0010" },
  ] });
  render(<LangContext.Provider value={{ lang: "zh", setLang: vi.fn(), t: createT("zh") }}>
    <ProfileBalance profile={profile} />
  </LangContext.Provider>);
  expect(call).not.toHaveBeenCalled();
  await check();
  expect(call).toHaveBeenCalledWith("profile_balance", { profileId: "p" });
  expect(button().textContent).toContain("CNY 0.00 · USD 0.0010");
  expect(button().title).toContain("余额不足");
});

it("5 分钟标记缓存，断网时保留至 10 分钟，不轮询", async () => {
  vi.useFakeTimers();
  call.mockResolvedValueOnce(result).mockRejectedValueOnce("network");
  render(<ProfileBalance profile={profile} />);
  await check();
  act(() => vi.advanceTimersByTime(300000));
  expect(button().textContent).toContain("Cached CNY 3.40");
  expect(button().title).toContain("5 min ago");
  await check();
  expect(button().title).toContain("Cannot reach");
  expect(button().textContent).toContain("3.40");
  act(() => vi.advanceTimersByTime(300000));
  expect(button().title).not.toContain("3.40");
  expect(call).toHaveBeenCalledTimes(2);
});

it("鉴权失败立即撤下旧值", async () => {
  call.mockResolvedValueOnce(result).mockRejectedValueOnce("auth");
  render(<ProfileBalance profile={profile} />);
  await check();
  await check();
  expect(button().title).toContain("API key");
  expect(button().title).not.toContain("3.40");
});

it("切换配置后迟到的结果不能替换新余额，原地换密钥也会清空", async () => {
  let finish!: (v: unknown) => void;
  call.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; })).mockResolvedValueOnce(result);
  const { rerender } = render(<ProfileBalance profile={profile} />);
  await check();
  expect((button() as HTMLButtonElement).disabled).toBe(true);
  const next = { ...profile, id: "next" };
  rerender(<ProfileBalance profile={next} />);
  await check();
  await act(async () => finish({ is_available: true, balance_infos: [{ currency: "USD", total_balance: "11" }] }));
  expect(button().textContent).toBe("CNY 3.40");
  rerender(<ProfileBalance profile={{ ...next }} />);
  expect(button().textContent).toBe("Balance");
});
