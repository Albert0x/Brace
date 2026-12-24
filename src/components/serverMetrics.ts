// 把 remoteTasks.ts 里 metrics 脚本的输出拆成监控页要的数据

export interface Metrics {
  system: string;
  uptimeHours: string;
  // pct 解析不出来时为 undefined，界面只显示原文，不画刻度
  memory: { pct?: number; text: string };
  disk: { pct?: number; text: string };
  cpu: { pct?: number; text: string };
  network: string;
  columns: string[];
  processes: string[][];
}

const percent = (line = "") => {
  const m = /^([\d.]+)%$/.exec(line.trim());
  return { pct: m ? Number(m[1]) : undefined, text: line.trim() || "…" };
};

export function parseMetrics(text: string): Metrics {
  const lines = text.trim().split("\n");
  const mem = /^([\d.]+) \/ ([\d.]+) MiB$/.exec(lines[2]?.trim() ?? "");
  const total = mem ? Number(mem[2]) : 0;
  // procps 给 PID COMMAND %CPU %MEM，busybox 给 PID COMMAND RSS
  const columns = lines[6]?.trim().split(/\s+/) ?? [];
  const tail = Math.max(0, columns.length - 2);
  const processes = lines.slice(7).flatMap((line) => {
    const p = line.trim().split(/\s+/);
    if (p.length < columns.length) return [];
    // 进程名里可能有空格，所以两头按列数取，中间全归进程名
    return [[p[0], p.slice(1, p.length - tail).join(" "), ...p.slice(p.length - tail)]];
  });
  return {
    system: lines[0] ?? "",
    uptimeHours: lines[1]?.trim() ?? "",
    memory: {
      pct: mem && total > 0 ? Math.round((Number(mem[1]) / total) * 100) : undefined,
      text: lines[2]?.trim() || "…",
    },
    disk: percent(lines[3]),
    cpu: percent(lines[4]),
    network: lines[5]?.trim() || "…",
    columns,
    processes,
  };
}
