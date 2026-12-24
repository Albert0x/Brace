import { describe, expect, it } from "vitest";
import { parseMetrics } from "./serverMetrics";
import { formatSize } from "./remoteTasks";

describe("parseMetrics", () => {
  it("解析 procps 输出，进程名里可以有空格", () => {
    const m = parseMetrics(
      "Linux 6.8.0\n412\n4096 / 8192 MiB\n81%\n23.4%\n↓ 312.0  ↑ 1.8 KiB/s\n    PID COMMAND         %CPU %MEM\n  21874 node            14.2  1.8\n    987 tmux: server     1.1  0.4\n",
    );
    expect(m.memory.pct).toBe(50);
    expect(m.disk.pct).toBe(81);
    expect(m.cpu.pct).toBe(23.4);
    expect(m.columns).toEqual(["PID", "COMMAND", "%CPU", "%MEM"]);
    expect(m.processes).toEqual([
      ["21874", "node", "14.2", "1.8"],
      ["987", "tmux: server", "1.1", "0.4"],
    ]);
  });

  it("busybox 只有三列；读不到的值保留原文，不编百分比", () => {
    const m = parseMetrics("Linux\n2\n0 / 0 MiB\n-\n-\n↓ 0  ↑ 0 KiB/s\nPID COMMAND RSS\n1 init 900");
    expect(m.memory.pct).toBeUndefined();
    expect(m.cpu).toEqual({ pct: undefined, text: "-" });
    expect(m.processes).toEqual([["1", "init", "900"]]);
  });

  it("还没拿到数据时不报错", () => {
    const m = parseMetrics("");
    expect(m.processes).toEqual([]);
    expect(m.cpu.text).toBe("…");
  });
});

it("formatSize 按 1024 换算", () => {
  expect([0, 612, 1434, 26 * 1024 * 1024].map(formatSize)).toEqual(["0 B", "612 B", "1.4 KB", "26.0 MB"]);
});
