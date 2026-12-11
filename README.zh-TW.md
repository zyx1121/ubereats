<!-- 翻譯自 README.md。只翻 "For AI agents" 以上的章節，英文版更新時一起改。 -->

<div align="center">

<h1>Uber Eats</h1>

<p><strong>讀你自己 Uber 與 Uber Eats 收據信的 MCP server：花費、常點的店、分帳記錄。</strong></p>

[![CI](https://img.shields.io/github/actions/workflow/status/zyx1121/ubereats/check.yml?branch=main&style=flat-square&label=CI)](https://github.com/zyx1121/ubereats/actions)
[![npm](https://img.shields.io/npm/v/@zyx1121/ubereats?style=flat-square)](https://www.npmjs.com/package/@zyx1121/ubereats)
[![License](https://img.shields.io/github/license/zyx1121/ubereats?style=flat-square)](LICENSE)

[English](README.md) | **繁體中文** | [简体中文](README.zh-CN.md)

</div>

給在台灣用 Uber Eats、想讓 agent 回答「花了多少、都點哪裡、誰還欠我」的人。它從你自己的信箱讀 Uber 收據信，把訂單存在你電腦上的 SQLite 檔，並記下共同訂單誰欠你多少。不用登入 Uber，不用帳號，也不用 API key。它不會下單、付款或寄信。

## 功能

- **讀你自己的信**：一個放 `.eml` 檔的資料夾、一個 mbox 檔(例如 Google Takeout 匯出)，或走 TLS 的 IMAP 信箱。
- **只讀**：IMAP 以唯讀開信箱，用 `BODY.PEEK` 取信，不會把信標成已讀、搬移或刪除。
- **一份訂單資料**：Eats 訂單、乘車、Uber One 扣款，含店家、總額、折扣、卡號末 4 碼與時間，另從電子發票信補 Uber 的費用。
- **回答花費**：每月或每年的總額，依種類與店家分，並扣掉朋友還的錢算出你自己的部分。
- **列出常點的店**：次數多的在前，含平均與最後一次。
- **分帳記錄**：記下一筆訂單誰欠多少，查誰還沒還，再標成已付。
- **可重複執行**：每封信依 Message-ID 只讀一次，再同步一次不會多加。

## 快速開始

需要 [Node.js](https://nodejs.org) 22.13 以上。

1. 在終端機選擇收據信的位置：

   ```sh
   npx -y @zyx1121/ubereats init
   ```

   它會問信件來源，讀一次 Uber 信並印出筆數。來源可以是：

   | 來源 | 填入 |
   |------|------|
   | `.eml` 資料夾 | 資料夾路徑，子資料夾也會讀 |
   | mbox 檔 | 檔案路徑，例如 [Google Takeout](https://takeout.google.com) 匯出的 `.mbox`(只選郵件) |
   | IMAP | `imaps://you%40example.com@imap.example.com/INBOX`，再依提示輸入應用程式密碼 |

2. 把 server 加進你的 client,指令與設定見[英文版 Quick start](README.md#quick-start)(Claude Code、Codex、Cursor、VS Code、Claude Desktop、Muse Code)。Claude Code 是：

   ```sh
   claude mcp add --scope user --transport stdio ubereats -- npx -y @zyx1121/ubereats
   ```

3. 開新的 session,問「我這個月 Uber Eats 花了多少？」。

### IMAP 登入

用應用程式密碼，不要用主密碼。密碼存在資料目錄的 `config.json`(權限 600)，不會出現在工具結果或 log。

| 信箱 | URL | 密碼 |
|------|-----|------|
| Gmail | `imaps://you%40gmail.com@imap.gmail.com/INBOX` | [應用程式密碼](https://myaccount.google.com/apppasswords)，需先開兩步驟驗證 |
| iCloud 郵件 | `imaps://you@imap.mail.me.com/INBOX`(`@icloud.com` 前面的名稱) | account.apple.com 的 [App 專用密碼](https://support.apple.com/zh-tw/102654) |
| Outlook.com | 不支援 | Outlook.com 的 IMAP 只收 OAuth2，請把收據匯出成 `.eml` 或 mbox |

使用者名稱裡的 `@` 寫成 `%40`。收據放在別的資料夾時，把資料夾名稱寫在 URL 最後。

## 工具

| 工具 | 做什麼 | 寫入？ |
|------|--------|--------|
| `ubereats_sync` | 立刻讀新的收據信，回傳筆數 | 寫 |
| `ubereats_orders` | 訂單，新的在前：店家、總額、折扣、卡號、費用、時間 | 讀 |
| `ubereats_spend` | 某月或某年的總額：你自己的部分、各種類、前幾名店家 | 讀 |
| `ubereats_usual` | 常點的店：次數、花費、平均、最後一次 | 讀 |
| `ubereats_split` | 記下一筆訂單誰欠多少，可給金額或平分 | 寫 |
| `ubereats_debts` | 誰還欠你，依人與依筆 | 讀 |
| `ubereats_mark_paid` | 把一筆標成已付或未付 | 寫 |
| `ubereats_status` | 筆數與最後一次同步 | 讀 |

金額是新台幣，時間是台北時間。上次同步超過 15 分鐘時，讀取工具會先同步。

## 設定

| 變數 | 設定 | 預設 |
|------|------|------|
| `UBEREATS_DATA` | `ubereats.db` 與 `config.json` 的目錄 | `~/.local/share/ubereats-mcp`(Linux)、`~/Library/Application Support/ubereats-mcp`(macOS)、`%LOCALAPPDATA%\ubereats-mcp`(Windows) |
| `UBEREATS_MAIL` | 信件來源，優先於 `config.json` | 由 `init` 設定 |
| `UBEREATS_IMAP_PASSWORD` | IMAP 應用程式密碼，優先於 `config.json` | 由 `init` 設定 |
| `UBEREATS_SINCE` | 略過這天以前的信(`YYYY-MM-DD`) | 無 |

要全部清掉，關掉 client 後刪除這個目錄。

## 限制

- **台灣收據**：只讀 Uber 台灣的繁中收據信，其他國家的信算作略過。
- **沒有品項**：收據信沒有品項，所以常點的是店家，分帳金額由你提供。
- **團購**：別人開的團購，收據有寄到你信箱才會出現。
- **Outlook.com** 的 IMAP 需要 OAuth2，這個 server 不支援。
- **信件格式**：Uber 隨時可能改信件格式，讀不懂的信會算在 `ubereats_status`。

## 自架

這個 repo 也跑擁有者自己的 hosted 版本：從信件封存收收據、透過 Mac 上已登入的瀏覽器補品項，並對上 [finance](https://github.com/zyx-tw/finance) 的刷卡紀錄。它的 MCP server 另有 `ubereats_ride_estimate`：用同一個登入狀態查即時叫車價錢，包括現在與 Uber Reserve 預約時間。它只為一個人的機器而做，不在 npm 套件裡。設定見 [`deploy/kilo/`](deploy/kilo) 與 [AGENTS.md](AGENTS.md)。

## License

[MIT](LICENSE)
