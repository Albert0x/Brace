# Brace · A terminal for Windows developers

See **Claude Code and Codex usage** in the status bar and check your **DeepSeek balance** on demand. Review Git diffs, open SSH sessions and query databases in the same window.

[Download for Windows x64](https://github.com/Albert0x/Brace/releases/latest) · [User guide](docs/USAGE.md) · [Website](https://brace-lime.vercel.app) · [简体中文](README.zh-CN.md)

[![Release](https://img.shields.io/github/v/release/Albert0x/Brace)](https://github.com/Albert0x/Brace/releases/latest) [![CI](https://github.com/Albert0x/Brace/actions/workflows/ci.yml/badge.svg)](https://github.com/Albert0x/Brace/actions/workflows/ci.yml) [![Downloads](https://img.shields.io/github/downloads/Albert0x/Brace/total)](https://github.com/Albert0x/Brace/releases) [![MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[![Example status bar with context, five-hour and weekly usage](web/pic/usage.png)](https://brace-lime.vercel.app/usage.html?lang=en)

**Try two examples in your browser** · [Claude Code: 5h 80% leaves 20%](https://brace-lime.vercel.app/usage.html?lang=en&agent=claude&used=80) · [Codex: 25% context and 124K tokens](https://brace-lime.vercel.app/usage.html?lang=en&agent=codex&used=25)

Move the slider and copy a link to your example. [Suggest clearer labels](https://github.com/Albert0x/Brace/discussions/47)

If Brace helps you, **star this repository** to find it again later.

## Quick start

1. On Windows 10 or 11, download and run `Brace_x.y.z_x64-setup.exe` from [Releases](https://github.com/Albert0x/Brace/releases/latest). Verify the source before installing. The installer currently lacks a Windows code signature.
2. Open a local tab and run your installed `codex`. Once session data is available, look for context usage and the session token count at the bottom.
3. For Claude Code, enable Claude usage under **Settings → General → Agent Usage** and restart Claude. Already using a custom statusLine? Read the [setup guide](docs/USAGE.md#claude) first.

![Brace with a file tree and PowerShell terminal](web/pic/home.png)

### Usage or balance?

Claude Code can report context, five-hour and weekly usage through statusLine. Codex data comes from local session logs. Percentages show how much you have used.

For money, activate a profile with the official DeepSeek endpoint and a secret key. Click **Balance** in a local tab to query the official API. Hover for currency and age. Brace marks cached results after five minutes and hides them after ten. Changing the active profile does not change the environment of existing shells.

**Windows guides** · [Claude Code limits](https://brace-lime.vercel.app/claude-code-usage.html) · [Codex context vs. tokens](https://brace-lime.vercel.app/codex-context.html) · [DeepSeek balance](https://brace-lime.vercel.app/deepseek-balance.html)

[Changelog](CHANGELOG.md) · [Security and privacy](SECURITY.md) · [Discussions](https://github.com/Albert0x/Brace/discussions) · [Report an issue](https://github.com/Albert0x/Brace/issues/new/choose)

## Features

- Multiple terminal tabs backed by native pseudo terminals
- PowerShell, Command Prompt, and Git Bash discovery on Windows
- File tree synchronized with the active PowerShell working directory, with
  auto-refresh on filesystem changes
- Environment variable profiles for switching API endpoints and proxies per
  terminal, with secrets encrypted at rest via Windows DPAPI
- Git decorations in the tree, plus a commit panel with per-file selection and diffs
- Search across terminal output with match highlighting and a hit counter
- Clickable links, copy and paste, configurable font size and scrollback
- Resizable file tree pane
- SSH workspaces with pinned host fingerprints, SFTP transfers and remote text editing
- Optional AI command drafts for review before execution with `Ctrl+Shift+K`
- Database workspace for PostgreSQL, MySQL and SQLite: query editor, table
  browsing, row editing, read-only by default, passwords never saved
- Session restore for the previous tab group (shell + directory per tab)
- Built-in themes and optional custom backgrounds
- Tauri desktop packaging for Windows

<details>
<summary>Preview the database workspace</summary>

![Database workspace](web/pic/database.png)

</details>

## Technology

| Layer | Technology |
| --- | --- |
| Desktop runtime | Tauri 2 |
| Frontend | React 19, TypeScript 5, Vite 7 |
| Terminal | xterm.js 6 |
| Native backend | Rust, `portable-pty` |
| Package manager | pnpm 9.15.9 |

## Prerequisites

- Node.js 22 (see `.nvmrc`)
- Corepack with pnpm 9.15.9
- A current stable Rust toolchain
- Platform prerequisites from the
  [Tauri documentation](https://v2.tauri.app/start/prerequisites/)

Enable the repository package manager:

```bash
corepack enable
corepack prepare pnpm@9.15.9 --activate
```

Do not use `pnpm install --force` to bypass a lockfile version mismatch. It can
rewrite the lockfile and introduce unrelated dependency changes.

## Development

```bash
pnpm install --frozen-lockfile
pnpm desktop:dev
```

Frontend-only development is available with `pnpm dev`, but PTY, filesystem,
window, and opener APIs require the Tauri runtime.

## Validation and Build

Every change must pass the checks relevant to the modified code. CI runs all of
these on Windows for every push and pull request:

```bash
pnpm lint
pnpm test
pnpm build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
```

CI does **not** build a platform package. Do that before publishing one — a
frontend build alone does not prove that native terminal behavior works:

```bash
pnpm desktop:build
```

Releases run it through
[`.github/workflows/release.yml`](.github/workflows/release.yml), triggered by a
tag.

## Project Structure

```text
src/
  components/          React terminal, file tree, and settings components
  App.tsx              Application state, tabs, shortcuts, and layout
  themes.ts            Terminal and application themes
src-tauri/
  src/lib.rs           Assembly only — state, command registration, exit cleanup
  src/pty.rs           PTY sessions, reader/sender threads, exit detection
  src/ssh.rs           Saved SSH targets and ssh command assembly
  src/*.rs             One module per domain: git, fs_ops, preview, profiles,
                       usage, shells, system, diagnostics
  capabilities/        Tauri permission declarations
  tauri.conf.json      Window, security, and packaging configuration
```

## Platform Status

Windows only. What "supported" actually covers:

| Capability | Status |
| --- | --- |
| Windows version | 10 and 11 (acrylic window chrome is 11-only) |
| Shell discovery | PowerShell 5.1, PowerShell 7, CMD, Git Bash |
| Working-directory sync | All detected shells, via OSC 9;9 prompt injection |
| Secret storage | DPAPI, scoped to the current Windows user account |
| Native shortcuts | Ctrl-based |

macOS and Linux are out of scope. Platform-specific code sits behind
`#[cfg(windows)]` boundaries so a future port would have seams to work with,
but no port is planned.

## Troubleshooting

### pnpm reports an incompatible lockfile

Use the declared pnpm version:

```bash
corepack pnpm@9.15.9 install --frozen-lockfile
```

### Cargo cannot connect to a localhost proxy

Inspect `HTTP_PROXY`, `HTTPS_PROXY`, and `ALL_PROXY`. A stale proxy such as
`127.0.0.1:<port>` prevents Cargo from downloading crates when no proxy client
is listening. Fix the environment rather than editing dependency metadata.

## Contributing

Read [CONTRIBUTING.md](./CONTRIBUTING.md) before starting work. It defines the
branch, commit, pull request, cross-platform, security, and validation rules for
this repository.

## Current Limitations

- `cmd.exe` expands `%VAR%` inside double-quoted arguments, and no amount of
  string-level quoting prevents it. Paths containing `%` can therefore behave
  unexpectedly in CMD tabs. PowerShell and Git Bash tabs are unaffected.
- Environment profiles only apply to **newly created** terminals. A running
  process cannot have its environment changed — that is an OS rule, not an
  oversight.
- Images cannot be displayed inline. Terminal image protocols (sixel, iTerm2)
  are not implemented; Brace only tells you when the clipboard holds one.
- Auto-update requires the release to carry a valid `latest.json`. See
  [docs/RELEASING.md](docs/RELEASING.md) — a broken update channel fails
  silently.

These are known and accepted, not evidence that the surrounding behavior is
unsafe. Engineering work in flight is tracked in
[docs/ROADMAP.md](docs/ROADMAP.md).
