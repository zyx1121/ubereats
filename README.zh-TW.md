<!-- 翻譯自 README.md @ v2-mail-ledger。只翻 "For AI agents" 以上的章節，英文版更新時一起改。 -->

<div align="center">

<h1>Uber Eats</h1>

<p><strong>從收據信收齊每筆 Uber 訂單，對上刷卡紀錄，並記團購欠款。</strong></p>

[![CI](https://img.shields.io/github/actions/workflow/status/zyx1121/ubereats/check.yml?branch=main&style=flat-square&label=CI)](https://github.com/zyx1121/ubereats/actions)
[![License](https://img.shields.io/github/license/zyx1121/ubereats?style=flat-square)](LICENSE)

[English](README.md) | **繁體中文** | [简体中文](README.zh-CN.md)

</div>

外送訂單會留下收據信、信用卡帳單上的一筆扣款，還有欠你錢的朋友。這個工具在收據信到達時收進來，存成一份訂單資料，再把每筆訂單對上 [finance](https://github.com/zyx-tw/finance) 裡的扣款。它不能下單，也不能付款。

## 功能

- **自動收集**：信件封存出現新的 Uber 收據就啟動一輪，不會定時查 Uber。
- **一份資料**：外送、叫車與 Uber One 扣款，含店家、每人品項、費用、優惠、卡與時間。
- **補齊信裡沒有的**：品項、費用與團購分帳來自 Uber 的訂單清單，透過已登入的 Safari 讀取。
- **對帳 finance**：每筆訂單對上扣款，扣款加上備註，兩邊沒對到的都列出來。
- **記團購欠款**：你付錢的團購誰欠多少，並依轉帳文字對上還款。

## 快速開始

在 kilo 上：

```sh
deploy/kilo/install.sh
```

接著在 kilo 的 Claude Code 問「這個月 Uber Eats 花了多少？」。

## 使用方式

| MCP 工具 | 回答 |
|----------|------|
| `ubereats_orders` | 訂單，新的在前，含品項、費用與對上的 finance 列 |
| `ubereats_spend` | 某月或某年的花費、自己的份與常去店家 |
| `ubereats_usual` | 自己最常點的品項 |
| `ubereats_debts` | 誰還欠你，每人與每筆 |
| `ubereats_mark_paid` | 把一筆標成已還或未還 |
| `ubereats_set_person` | 設定朋友的真名與轉帳時帶的文字 |
| `ubereats_reconcile` | 沒有訂單的扣款、沒有扣款的訂單、等帳單的訂單 |
| `ubereats_status` | 筆數與最近幾輪 |

結果的金額是新台幣元。只有 2 個帳本工具會寫入，而且只寫本機資料。

## 設定

| 變數 | 設定 | 預設 |
|------|------|------|
| `UBEREATS_DB` | 資料檔 | `~/.local/share/ubereats/ubereats.db` |
| `UBEREATS_START` | 從信與 finance 讀取的第一天 | `2026-09-01` |
| `UBEREATS_SAFARI_HOST` | 有已登入 Safari 的 ssh 主機 | `workbench` |
| `FINANCE_URL` | finance 伺服器 | `https://finance.zyx.tw` |
| `FINANCE_TOKEN` | finance 機器 token | `kilo-secrets get finance-token` |
| `SATCHEL_BIN` | 信件封存指令 | `satchel` |

## 運作方式

1. satchel 同步信箱後啟動 `ubereats.service`。
2. 這一輪解析新的 Uber 信：外送收據、叫車、Uber One 與電子發票。
3. 外送訂單缺品項時，透過 ssh 把 `scripts/fetch.py` 送到 Mac，在那裡讀 Uber 的訂單清單。
4. 從 finance 讀 Uber 扣款，用最小成本指派配對訂單，再寫備註。

Uber 的網頁 API 前面有機器人檢查，只有 Mac 的瀏覽器 session 過得去。所以讀取在 Mac 上跑，cookie 不離開那台機器。

## 限制

- Uber 的網頁 API 是內部的，隨時可能改。
- 品項與分帳需要 Mac 上已登入的 Safari。沒登入時訂單只有信裡的資料，每天通知 home 一次。
- 封存開始前的信沒有收據，那些訂單由 Uber 的訂單清單補上。
- 還款只有在文字提到朋友、金額剛好時才自動對上。其他用 `ubereats_mark_paid` 標記。
