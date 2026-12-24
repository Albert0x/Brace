import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { GitStatus } from "../components/FileTree";
import { usePolling } from "./usePolling";

// 当前目录的 git 状态（分支 + 每个文件的状态），随目录变化 + 定时刷新。
// 20s 一轮：git status 带 --ignored 比不带贵几倍，而分支和改动列表没那么急。
// 要立刻刷新的场合（刚提交完）调 refresh。
//
// includeIgnored 跟着「Git 装饰」开关走：被忽略的文件只有文件树的装饰用得到，
// 装饰关着的时候还去枚举 node_modules 里的几万条路径纯属白烧
export function useGitStatus(cwd: string, includeIgnored: boolean) {
  const [state, setState] = useState<{ cwd: string; status: GitStatus | null }>({
    cwd: "",
    status: null,
  });
  // 切目录后，上一个目录的慢响应不能盖掉新目录的结果
  const latest = useRef(cwd);
  useEffect(() => {
    latest.current = cwd;
  }, [cwd]);

  const refresh = useCallback(() => {
    invoke<GitStatus>("git_status", { cwd, includeIgnored })
      .then((g) => {
        if (latest.current === cwd) setState({ cwd, status: g.isRepo ? g : null });
      })
      .catch(() => {});
  }, [cwd, includeIgnored]);

  usePolling(refresh, 20000, [cwd, includeIgnored]);

  // stale：新目录的结果还没回来，gitStatus 仍是上一个目录的（留着是为了状态栏不闪）
  return { gitStatus: state.status, stale: state.cwd !== cwd, refresh };
}
