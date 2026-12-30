# Security and privacy

## Reporting a vulnerability

Please keep exploit details and private data out of public issues. If GitHub shows **Report a vulnerability** on the [Security page](https://github.com/Albert0x/Brace/security), use it. Otherwise open a public issue titled “Private security contact requested” with no technical details and wait for a private channel before sharing a reproduction.

Include the affected Brace and Windows versions, impact and minimal steps using synthetic data. Never include API keys, SSH keys, hostnames, account balances, terminal logs or real database contents.

## Before sharing a screenshot

Hide the status bar, project paths, tab titles, remote addresses and query results. Use a disposable project for reproductions.

## Data boundaries

- Windows DPAPI protects secret profile values at rest. Processes launched with a profile can read their inherited environment.
- Claude usage relies on an opt-in statusLine integration. Codex usage comes from local session logs.
- Clicking Balance sends the active DeepSeek profile credential to the official API. The request can retry once after a network failure.
- Review AI requests before sending them to a configured provider. SQL drafting may include schema names.
- Download installers from [GitHub Releases](https://github.com/Albert0x/Brace/releases). Brace verifies updater signatures. Windows publisher signing is separate.
