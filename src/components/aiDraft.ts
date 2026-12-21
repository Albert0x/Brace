// 起草命令面板的纯逻辑，单独拆出来好测
export interface Draft {
  command: string;
  explanation: string;
  risky: boolean;
}

// 标签的 shellType → 后端认的起草目标。远程标签一律按 Linux POSIX shell 起草；
// "default" 在 Windows 上就是 PowerShell（见 App.tsx isPosixShell 的注释）
export function draftShell(shellType: string | undefined): string {
  switch (shellType) {
    case "cmd":
      return "cmd";
    case "bash":
    case "zsh":
    case "sh":
      return "bash";
    case "ssh":
    case "workspace":
      return "remote";
    default:
      return "powershell";
  }
}

// 界面上只显示主机名，完整地址放 title。用户要核对的是「发给谁」
export function destinationHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
