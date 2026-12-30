# Brace · Windows 开发终端

在终端底部查看 **Claude Code 和 Codex 用量**，按需查询 **DeepSeek 余额**。同一个窗口还能看 Git 差异、连接 SSH、查数据库。

[下载 Windows x64 版](https://github.com/Albert0x/Brace/releases/latest) · [使用指南](docs/USAGE.zh-CN.md) · [官网](https://brace-lime.vercel.app) · [English](README.md)

[![Release](https://img.shields.io/github/v/release/Albert0x/Brace)](https://github.com/Albert0x/Brace/releases/latest) [![CI](https://github.com/Albert0x/Brace/actions/workflows/ci.yml/badge.svg)](https://github.com/Albert0x/Brace/actions/workflows/ci.yml) [![Downloads](https://img.shields.io/github/downloads/Albert0x/Brace/total)](https://github.com/Albert0x/Brace/releases) [![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[![状态栏示例，分别显示上下文占用、5 小时和每周用量](web/pic/usage.png)](https://brace-lime.vercel.app/usage.html?lang=zh)

**免安装体验** · [Claude Code 的 5h 80% 表示还剩 20%](https://brace-lime.vercel.app/usage.html?lang=zh&agent=claude&used=80) · [Codex 上下文占用 25%，累计 124K Token](https://brace-lime.vercel.app/usage.html?lang=zh&agent=codex&used=25)

拖动滑块，可以复制链接分享当前示例。[讨论用量标注](https://github.com/Albert0x/Brace/discussions/47)

如果 Brace 对你有用，欢迎在仓库顶部点 **Star**，方便下次找到它。

## 第一次使用

1. 在 Windows 10 或 11 上，从[正式发布页](https://github.com/Albert0x/Brace/releases/latest)下载并运行 `Brace_x.y.z_x64-setup.exe`。当前安装包没有 Windows 代码签名，请核对来源。
2. 打开本地标签，启动已安装的 `codex`。有会话数据后，底部会显示上下文占用和 token 总数。
3. 使用 Claude Code 时，先在设置的「常规」里开启 Claude 用量，再重启 Claude。已有自定义 statusLine 时，请先看[配置说明](docs/USAGE.zh-CN.md#claude)。

![Brace 文件树和 PowerShell 终端](web/pic/home.png)

### 用量和余额有什么区别？

Claude Code 的 statusLine 可以提供上下文、5 小时和每周用量。Codex 数据来自本机会话日志。百分比表示已用比例。

配置官方 DeepSeek 地址和密钥，激活配置组，再点击本地标签的**余额**。只有点击时才向官方接口查询，悬停可查看币种和查询时间。缓存满 5 分钟会标记，10 分钟后不再显示。切换配置组后，已有终端进程仍使用启动时的环境。

**实用教程** · [Claude Code 额度](https://brace-lime.vercel.app/claude-code-usage.zh-CN.html) · [Codex 上下文与 Token](https://brace-lime.vercel.app/codex-context.zh-CN.html) · [DeepSeek 余额](https://brace-lime.vercel.app/deepseek-balance.zh-CN.html)

[版本记录](CHANGELOG.md) · [安全与隐私](SECURITY.md) · [讨论区](https://github.com/Albert0x/Brace/discussions) · [反馈问题](https://github.com/Albert0x/Brace/issues/new/choose)

## 功能

- 使用原生伪终端实现多终端标签
- 在 Windows 上检测 PowerShell、命令提示符和 Git Bash
- 文件树跟随当前 PowerShell 工作目录，文件变化自动刷新
- 环境变量配置组，一键切换中转 API 端点与代理，密钥经 Windows DPAPI 加密后落盘
- 文件树 Git 装饰，提交面板支持按文件勾选与 diff 查看
- 支持搜索、链接跳转、复制粘贴和字体大小设置
- 数据库工作区，支持 PostgreSQL、MySQL 和 SQLite：写 SQL、浏览和编辑表数据，默认只读，密码不落盘
- 会话恢复：重开自动还原上次的标签组（每个标签的 shell 与目录）
- 内置主题和自定义背景
- 支持 Tauri 的 Windows 桌面打包
- SSH 标签与 SFTP 文件传输
- 按 `Ctrl+Shift+K` 用 AI 起草命令，确认后自行执行

<details>
<summary>查看数据库工作区截图</summary>

![Database workspace](web/pic/database.png)

</details>

## 技术栈

| 分层 | 技术 |
| --- | --- |
| 桌面运行时 | Tauri 2 |
| 前端 | React 19、TypeScript 5、Vite 7 |
| 终端 | xterm.js 6 |
| 原生后端 | Rust、`portable-pty` |
| 包管理器 | pnpm 9.15.9 |

## 环境要求

- Node.js 22，版本参考 `.nvmrc`
- Corepack 和 pnpm 9.15.9
- 最新稳定版 Rust 工具链
- [Tauri 官方文档](https://v2.tauri.app/zh-cn/start/prerequisites/)要求的平台依赖

启用项目指定的包管理器：

```bash
corepack enable
corepack prepare pnpm@9.15.9 --activate
```

不要使用 `pnpm install --force` 绕过锁文件版本不兼容。该操作可能重写锁文件并
引入与当前需求无关的依赖变更。

## 本地开发

```bash
pnpm install --frozen-lockfile
pnpm desktop:dev
```

可以使用 `pnpm dev` 只运行前端，但 PTY、文件系统、窗口和链接打开能力必须在
Tauri 运行时中验证。

## 验证与构建

每次变更必须执行与修改范围对应的检查：

```bash
pnpm build
cargo check --locked --manifest-path src-tauri/Cargo.toml
pnpm desktop:build
```

发布平台安装包前必须执行 `pnpm desktop:build`。仅前端构建通过不能证明原生终端
功能正常。

## 项目结构

```text
src/
  components/          终端、文件树和设置 React 组件
  App.tsx              应用状态、标签、快捷键和布局
  themes.ts            终端与应用主题
src-tauri/
  src/lib.rs           PTY 会话、文件系统命令和 Shell 检测
  capabilities/        Tauri 权限声明
  tauri.conf.json      窗口、安全和打包配置
```

## 平台支持情况

仅支持 Windows。「支持」具体覆盖到什么程度：

| 能力 | 状态 |
| --- | --- |
| Windows 版本 | 10 和 11（亚克力窗口效果仅 11 有） |
| Shell 检测 | PowerShell 5.1、PowerShell 7、CMD、Git Bash |
| 工作目录同步 | 所有检测到的 Shell，靠 OSC 9;9 prompt 注入 |
| 密钥存储 | DPAPI，绑定当前 Windows 用户账户 |
| 原生快捷键 | 基于 Ctrl |

macOS 和 Linux 不在范围内。平台相关代码都放在 `#[cfg(windows)]` 边界后面，
将来真要移植还有接缝可用，但目前没有计划。

## 常见问题

### pnpm 提示锁文件不兼容

使用项目指定的 pnpm 版本：

```bash
corepack pnpm@9.15.9 install --frozen-lockfile
```

### Cargo 无法连接本地代理

检查 `HTTP_PROXY`、`HTTPS_PROXY` 和 `ALL_PROXY`。如果代理客户端未运行，残留的
`127.0.0.1:<port>` 配置会导致 Cargo 无法下载依赖。应修复本地环境，而不是修改
依赖元数据。

## 参与维护

开发前必须阅读 [CONTRIBUTING.md](./CONTRIBUTING.md)，其中规定了分支、提交、
Pull Request、跨平台、安全和验证要求。

## 当前限制

- CMD 会展开双引号中的 %VAR%，含百分号的路径可能出现意外行为。
- 修改环境配置组只影响新建终端，现有进程的环境保持不变。
- 暂不支持在终端内直接显示图片。
- 自动更新依赖有效的 latest.json，详见[发布指南](docs/RELEASING.md)。

[查看路线图](docs/ROADMAP.md)
