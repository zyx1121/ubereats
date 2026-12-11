<div align="center">

<h1>Uber Eats</h1>

<p><strong>An MCP server for your own Uber and Uber Eats receipts: spend, usual stores and a split ledger.</strong></p>

[![CI](https://img.shields.io/github/actions/workflow/status/zyx1121/ubereats/check.yml?branch=main&style=flat-square&label=CI)](https://github.com/zyx1121/ubereats/actions)
[![npm](https://img.shields.io/npm/v/@zyx1121/ubereats?style=flat-square)](https://www.npmjs.com/package/@zyx1121/ubereats)
[![Glama](https://img.shields.io/badge/Glama-MCP%20server-blue?style=flat-square)](https://glama.ai/mcp/servers/zyx1121/ubereats)
[![License](https://img.shields.io/github/license/zyx1121/ubereats?style=flat-square)](LICENSE)

**English** | [繁體中文](README.zh-TW.md) | [简体中文](README.zh-CN.md)

</div>

```text
> How much did I spend on Uber Eats in November, and where?
ubereats_spend { "month": "2026-11" }
  total 4,120  own share 3,610  rides 0
  top stores: 測試小吃 1,210 (4)  測試咖啡 640 (5)  ...
```

For anyone in Taiwan who orders on Uber Eats and wants an agent to answer "how much, where, and who still owes me". The server reads Uber's receipt mail from your own mailbox, keeps the orders in a SQLite file on your machine, and keeps a ledger of who owes you for shared orders. It needs no Uber login, no account and no API key. It never orders, pays or sends mail.

## Features

- **Reads your own mail**: a folder of `.eml` files, an mbox file (such as a Google Takeout export) or an IMAP mailbox over TLS.
- **Read only**: IMAP opens the mailbox read only and fetches with `BODY.PEEK`, so no message is marked read, moved or deleted.
- **Keeps one store**: Eats orders, rides and Uber One charges, with store, total, savings, card and time, plus Uber's fees from the e-invoice mail.
- **Answers spend**: totals per month or year, per kind and per store, with your own share after friends pay back.
- **Lists your usual stores**: most ordered first, with the average and the last order.
- **Keeps a split ledger**: record who owes what for an order, see who still owes, and mark shares paid.
- **Safe to repeat**: each mail is read once, by its Message-ID; a second sync adds nothing.

## Quick start

You need [Node.js](https://nodejs.org) 22.13 or later.

1. Choose where your receipt mail is, in a terminal:

   ```sh
   npx -y @zyx1121/ubereats init
   ```

   It asks for the mail source, reads the Uber mail once and prints the counts. The source is one of:

   | Source | Give |
   |--------|------|
   | A folder of `.eml` files | its path; subfolders are read too |
   | An mbox file | its path, for example the `.mbox` file from [Google Takeout](https://takeout.google.com) (Mail only) |
   | IMAP | `imaps://you%40example.com@imap.example.com/INBOX`, then an app password when asked |

2. Add the server to your client:

   | Client | Install |
   |--------|---------|
   | Claude Code | `claude mcp add --scope user --transport stdio ubereats -- npx -y @zyx1121/ubereats` |
   | Codex | `codex mcp add ubereats -- npx -y @zyx1121/ubereats` |
   | Cursor | [![Install in Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/en/install-mcp?name=ubereats&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkB6eXgxMTIxL3ViZXJlYXRzIl19) |
   | VS Code | [![Install in VS Code](https://img.shields.io/badge/VS_Code-Install_Server-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=ubereats&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22%40zyx1121%2Fubereats%22%5D%7D) |
   | Claude Desktop | add the JSON below to `claude_desktop_config.json` (Settings, Developer, Edit Config) |
   | Muse Code | add the Muse Code block below to `~/.config/muse/settings.json` |

   ```json
   { "mcpServers": { "ubereats": { "command": "npx", "args": ["-y", "@zyx1121/ubereats"] } } }
   ```

   Muse Code reads `mcp_servers`, and its settings file needs `schema_version`. Merge this into the file:

   ```json
   {
     "schema_version": 1,
     "mcp_servers": {
       "ubereats": { "transport": "stdio", "command": "npx", "args": ["-y", "@zyx1121/ubereats"], "mode": "optional" }
     }
   }
   ```

3. Start a new session and ask "How much did I spend on Uber Eats this month?".

### IMAP sign-in

Use an app password, never your main password. The server keeps it in `config.json` (mode 600) in its data directory, and never puts it in a tool result or a log.

| Mail | URL | Password |
|------|-----|----------|
| Gmail | `imaps://you%40gmail.com@imap.gmail.com/INBOX` | an [app password](https://myaccount.google.com/apppasswords); it needs 2-Step Verification |
| iCloud Mail | `imaps://you@imap.mail.me.com/INBOX` (the name before `@icloud.com`) | an [app-specific password](https://support.apple.com/en-us/102654) from account.apple.com |
| Outlook.com | not supported | Outlook.com IMAP takes OAuth2 only; export the receipts to `.eml` files or an mbox file instead |

Write `@` in the user as `%40`. Name another folder at the end of the URL when your receipts are filed there.

### Cloud agents

A cloud agent with its own VM, such as Meta Muse, can run the server there on mail you export. Upload an mbox file or a zip of `.eml` files with your Uber receipts, then paste this prompt:

```text
Install the MCP server @zyx1121/ubereats on your own machine and use it for me.
1. Make sure Node.js 22.13 or later is installed: run `node --version`, and install Node.js 22 or 24 if it is missing or older.
2. Put the mail file I uploaded in a folder; unzip it if it is a zip of .eml files.
3. Run `UBEREATS_MAIL=<that file or folder> npx -y @zyx1121/ubereats sync` and show me the counts.
4. Add it as a stdio MCP server: command `npx`, args `["-y", "@zyx1121/ubereats"]`, env `UBEREATS_MAIL=<the same path>`.
5. Call ubereats_spend with {} and tell me my total, my own share and my top 3 stores.
It reads only that mail. It never logs in to Uber, orders, pays or sends mail.
```

## Usage

| You ask | It calls |
|---------|----------|
| "How much did I spend on Uber Eats in November?" | `ubereats_spend { "month": "2026-11" }` |
| "Where do I order most?" | `ubereats_usual {}` |
| "Split yesterday's order with Amy and Ben" | `ubereats_orders { "limit": 5 }`, then `ubereats_split { "order_id": "...", "names": ["Amy", "Ben"] }` |
| "Who still owes me?" | `ubereats_debts {}` |
| "Amy paid me back" | `ubereats_mark_paid { "order_id": "...", "name": "Amy", "paid": true }` |

## Tools

| Tool | Does | Writes? |
|------|------|---------|
| `ubereats_sync` | Reads new receipt mail now and returns the counts | write |
| `ubereats_orders` | Orders newest first: store, total, savings, card, fees, time | read |
| `ubereats_spend` | Totals in a month or year: your own share, per kind, top stores | read |
| `ubereats_usual` | Your usual stores, with orders, spend, average and last order | read |
| `ubereats_split` | Records who owes what for an order, by amounts or an even split | write |
| `ubereats_debts` | Who still owes you, per person and per share | read |
| `ubereats_mark_paid` | Marks a share paid or unpaid | write |
| `ubereats_status` | Counts and the last sync | read |

Amounts are NT dollars. Times are Taipei time. The read tools sync first when the last sync is over 15 minutes old.

## Configuration

| Key | Sets | Default |
|-----|------|---------|
| `UBEREATS_DATA` | The directory of `ubereats.db` and `config.json` | `~/.local/share/ubereats-mcp` (Linux, or under `XDG_DATA_HOME`), `~/Library/Application Support/ubereats-mcp` (macOS), `%LOCALAPPDATA%\ubereats-mcp` (Windows) |
| `UBEREATS_MAIL` | The mail source, over `config.json` | set by `init` |
| `UBEREATS_IMAP_PASSWORD` | The IMAP app password, over `config.json` | set by `init` |
| `UBEREATS_SINCE` | Skip mail before this date (`YYYY-MM-DD`) | none |

To forget everything, close the client and delete that directory.

## How it works

```mermaid
flowchart LR
  A[MCP client] -- stdio --> B[npx @zyx1121/ubereats]
  B -- read only --> C[.eml folder, mbox or IMAP]
  B --> D[(ubereats.db on your machine)]
```

Each sync reads mail from Uber's receipt senders, parses Eats receipts, rides, Uber One charges and e-invoices, and saves each one once. Over IMAP it asks only for mail since the last sync, less 2 days. Nothing leaves your machine.

## Limits

- **Taiwan receipts**: the parser reads Uber Taiwan's Traditional Chinese receipt mail. Other countries' receipts are counted as skipped.
- **No items**: receipt mail has no item list, so usual orders are per store and splits are amounts you give.
- **Group orders**: a group order someone else started shows only when its receipt reached you.
- **Outlook.com** IMAP needs OAuth2, which this server does not do.
- **Mail format**: Uber can change its mail at any time; unreadable mail is counted in `ubereats_status`.

## Self-hosting

The repository also runs the owner's hosted version: a Bun service that collects receipts from a mail archive, fills in items from Uber's order list through a signed-in browser on the owner's Mac, and matches each order to its card charge in [finance](https://github.com/zyx-tw/finance). Its MCP server also has `ubereats_ride_estimate`: live ride fares, now and at Uber Reserve pickup times, read through the same signed-in session. It is built for one person's machines and is not part of the npm package. The setup is in [`deploy/kilo/`](deploy/kilo) and [AGENTS.md](AGENTS.md).

## For AI agents

Facts for coding agents and LLM tools. The rules for changing the code are in [AGENTS.md](AGENTS.md).

- **Summary**: local MCP server that reads Uber receipt mail from the user's own mailbox and answers spend, usual stores and a split ledger.
- **Type**: npm package with a stdio MCP server (`@zyx1121/ubereats`), plus the owner's hosted Bun service
- **Interfaces**: MCP tools `ubereats_*`, and CLI `ubereats init | sync | --version | --help`
- **Install**: `npx -y @zyx1121/ubereats init`, then add `npx -y @zyx1121/ubereats` as a stdio server
- **Run**: the MCP host starts `npx -y @zyx1121/ubereats`. Nothing to run by hand.
- **Verify**: `npx -y @zyx1121/ubereats sync` prints the counts; `ubereats_status` gives the totals
- **Config**: `UBEREATS_DATA`, `UBEREATS_MAIL`, `UBEREATS_IMAP_PASSWORD`, `UBEREATS_SINCE`
- **Secrets**: an IMAP app password in `config.json` (mode 600), or none for a file source
- **Limits**: read only on mail; never contacts Uber, orders, pays or sends mail

## Development

```sh
bun install --frozen-lockfile
bun run check
bun run build
```

The tests run offline with made-up mail. They never touch a real account.

## License

[MIT](LICENSE)
