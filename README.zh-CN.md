<!-- 翻译自 README.md @ v2-mail-ledger。只翻 "For AI agents" 以上的章节，英文版更新时一起改。 -->

<div align="center">

<h1>Uber Eats</h1>

<p><strong>从收据信收齐每笔 Uber 订单，对上刷卡记录，并记团购欠款。</strong></p>

[![CI](https://img.shields.io/github/actions/workflow/status/zyx1121/ubereats/check.yml?branch=main&style=flat-square&label=CI)](https://github.com/zyx1121/ubereats/actions)
[![License](https://img.shields.io/github/license/zyx1121/ubereats?style=flat-square)](LICENSE)

[English](README.md) | [繁體中文](README.zh-TW.md) | **简体中文**

</div>

外送订单会留下收据信、信用卡账单上的一笔扣款，还有欠你钱的朋友。这个工具在收据信到达时收进来，存成一份订单资料，再把每笔订单对上 [finance](https://github.com/zyx-tw/finance) 里的扣款。它不能下单，也不能付款。

## 功能

- **自动收集**：信件归档出现新的 Uber 收据就启动一轮，不会定时查 Uber。
- **一份资料**：外送、叫车与 Uber One 扣款，含店家、每人品项、费用、优惠、卡与时间。
- **补齐信里没有的**：品项、费用与团购分账来自 Uber 的订单清单，通过已登录的 Safari 读取。
- **对账 finance**：每笔订单对上扣款，扣款加上备注，两边沒对到的都列出来。
- **记团购欠款**：你付钱的团购谁欠多少，并依转账文字对上还款。

## 快速开始

在 kilo 上：

```sh
deploy/kilo/install.sh
```

接著在 kilo 的 Claude Code 问「这个月 Uber Eats 花了多少？」。

## 使用方式

| MCP 工具 | 回答 |
|----------|------|
| `ubereats_orders` | 订单，新的在前，含品项、费用与对上的 finance 列 |
| `ubereats_spend` | 某月或某年的花费、自己的份与常去店家 |
| `ubereats_usual` | 自己最常点的品项 |
| `ubereats_debts` | 谁还欠你，每人与每笔 |
| `ubereats_mark_paid` | 把一笔标成已还或未还 |
| `ubereats_set_person` | 设置朋友的真名与转账时带的文字 |
| `ubereats_reconcile` | 没有订单的扣款、没有扣款的订单、等账单的订单 |
| `ubereats_status` | 笔数与最近几轮 |

结果的金额是新台币元。只有 2 个账本工具会写入，而且只写本机资料。

## 设置

| 变量 | 设置 | 预设 |
|------|------|------|
| `UBEREATS_DB` | 资料文件 | `~/.local/share/ubereats/ubereats.db` |
| `UBEREATS_START` | 从信与 finance 读取的第一天 | `2026-09-01` |
| `UBEREATS_SAFARI_HOST` | 有已登录 Safari 的 ssh 主机 | `workbench` |
| `FINANCE_URL` | finance 服务器 | `https://finance.zyx.tw` |
| `FINANCE_TOKEN` | finance 机器 token | `kilo-secrets get finance-token` |
| `SATCHEL_BIN` | 信件归档命令 | `satchel` |

## 运作方式

1. satchel 同步信箱后启动 `ubereats.service`。
2. 这一轮解析新的 Uber 信：外送收据、叫车、Uber One 与电子发票。
3. 外送订单缺品项时，通过 ssh 把 `scripts/fetch.py` 送到 Mac，在那里读 Uber 的订单清单。
4. 从 finance 读 Uber 扣款，用最小成本指派配对订单，再写备注。

Uber 的网页 API 前面有机器人检查，只有 Mac 的浏览器 session 过得去。所以读取在 Mac 上跑，cookie 不离开那台机器。

## 限制

- Uber 的网页 API 是内部的，随时可能改。
- 品项与分账需要 Mac 上已登录的 Safari。沒登录时订单只有信里的资料，每天通知 home 一次。
- 归档开始前的信没有收据，那些订单由 Uber 的订单清单补上。
- 还款只有在文字提到朋友、金额刚好时才自动对上。其他用 `ubereats_mark_paid` 标记。
