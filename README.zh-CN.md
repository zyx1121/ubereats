<!-- 翻译自 README.md。只翻 "For AI agents" 以上的章节，英文版更新时一起改。 -->

<div align="center">

<h1>Uber Eats</h1>

<p><strong>读取你自己 Uber 与 Uber Eats 收据邮件的 MCP server：花费、常点的店、分账记录。</strong></p>

[![CI](https://img.shields.io/github/actions/workflow/status/zyx1121/ubereats/check.yml?branch=main&style=flat-square&label=CI)](https://github.com/zyx1121/ubereats/actions)
[![npm](https://img.shields.io/npm/v/@zyx1121/ubereats?style=flat-square)](https://www.npmjs.com/package/@zyx1121/ubereats)
[![License](https://img.shields.io/github/license/zyx1121/ubereats?style=flat-square)](LICENSE)

[English](README.md) | [繁體中文](README.zh-TW.md) | **简体中文**

</div>

给在台湾用 Uber Eats、想让 agent 回答“花了多少、都点哪里、谁还欠我”的人。它从你自己的邮箱读取 Uber 收据邮件，把订单存在你电脑上的 SQLite 文件里，并记下共同订单谁欠你多少。不用登录 Uber，不用账号，也不用 API key。它不会下单、付款或发邮件。

## 功能

- **读你自己的邮件**：一个放 `.eml` 文件的文件夹、一个 mbox 文件(例如 Google Takeout 导出)，或走 TLS 的 IMAP 邮箱。
- **只读**：IMAP 以只读方式打开邮箱，用 `BODY.PEEK` 取信，不会把邮件标为已读、移动或删除。
- **一份订单数据**：Eats 订单、乘车、Uber One 扣款，含店家、总额、折扣、卡号末 4 位与时间，另从电子发票邮件补上 Uber 的费用。
- **回答花费**：每月或每年的总额，按种类与店家分，并扣掉朋友还的钱算出你自己的部分。
- **列出常点的店**：次数多的在前，含平均与最后一次。
- **分账记录**：记下一笔订单谁欠多少，查谁还没还，再标为已付。
- **可重复执行**：每封邮件按 Message-ID 只读一次，再同步一次不会重复添加。

## 快速开始

需要 [Node.js](https://nodejs.org) 22.13 以上。

1. 在终端选择收据邮件的位置：

   ```sh
   npx -y @zyx1121/ubereats init
   ```

   它会询问邮件来源，读取一次 Uber 邮件并打印笔数。来源可以是 `.eml` 文件夹、mbox 文件，或 `imaps://you%40example.com@imap.example.com/INBOX` 加应用专用密码。

2. 把 server 加进你的 client,命令与配置见[英文版 Quick start](README.md#quick-start)。Claude Code 是：

   ```sh
   claude mcp add --scope user --transport stdio ubereats -- npx -y @zyx1121/ubereats
   ```

3. 开新的 session,问“我这个月 Uber Eats 花了多少？”。

IMAP 请用应用专用密码，不要用主密码。Gmail 与 iCloud 的设置见[英文版 IMAP sign-in](README.md#imap-sign-in)。Outlook.com 的 IMAP 只接受 OAuth2，请把收据导出成 `.eml` 或 mbox。

## 工具

| 工具 | 做什么 | 写入？ |
|------|--------|--------|
| `ubereats_sync` | 立即读取新的收据邮件，返回笔数 | 写 |
| `ubereats_orders` | 订单，新的在前 | 读 |
| `ubereats_spend` | 某月或某年的总额与你自己的部分 | 读 |
| `ubereats_usual` | 常点的店 | 读 |
| `ubereats_split` | 记下一笔订单谁欠多少 | 写 |
| `ubereats_debts` | 谁还欠你 | 读 |
| `ubereats_mark_paid` | 把一笔标为已付或未付 | 写 |
| `ubereats_status` | 笔数与最后一次同步 | 读 |

金额是新台币，时间是台北时间。数据与设置在 `UBEREATS_DATA` 目录，默认见[英文版 Configuration](README.md#configuration)。

## 限制

- 只读 Uber 台湾的繁体中文收据邮件。
- 收据邮件没有品项，所以常点的是店家，分账金额由你提供。
- Outlook.com 的 IMAP 需要 OAuth2，这个 server 不支持。

## License

[MIT](LICENSE)
