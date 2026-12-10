<div align="center">

<h1>Uber Eats</h1>

<p><strong>Every Uber order from its receipt mail, matched to its card charge, with group-order debts.</strong></p>

[![CI](https://img.shields.io/github/actions/workflow/status/zyx1121/ubereats/check.yml?branch=main&style=flat-square&label=CI)](https://github.com/zyx1121/ubereats/actions)
[![License](https://img.shields.io/github/license/zyx1121/ubereats?style=flat-square)](LICENSE)

**English** | [繁體中文](README.zh-TW.md) | [简体中文](README.zh-CN.md)

</div>

```
$ bun src/cli.ts run
{"collect":{"read":2,"orders":1,"invoices":1,"skipped":0,"failed":0},
 "detail":{"fetched":3,"joined":1,"added":0,"shares":2},
 "reconcile":{"charges":40,"matched":38,"notes":1,"repaid":0}}
```

Food orders leave a receipt in the mail, a charge on a card statement and friends who owe you money. This tool collects the receipts as they arrive, keeps one store of orders, and ties each order to its charge in [finance](https://github.com/zyx-tw/finance). It cannot order or pay.

## Features

- **Collects without being asked**: a new Uber receipt in the mail archive starts a run. Nothing polls Uber.
- **Keeps one store**: Eats orders, rides and Uber One charges, with store, items per person, fees, savings, card and time.
- **Fills in what mail lacks**: items, fees and group-order shares come from Uber's order list, read through the signed-in Safari session.
- **Cross-checks finance**: each order goes to its card charge, the charge gets a note, and both kinds of leftover are reported.
- **Tracks group-order debts**: who owes what for orders you paid, and repayments matched by the text their transfers carry.

## Quick start

On kilo:

```sh
deploy/kilo/install.sh
```

Then ask a Claude Code session on kilo "How much did I spend on Uber Eats this month?".

## Usage

| MCP tool | Answers |
|----------|---------|
| `ubereats_orders` | orders, newest first, with items, fees and the matched finance row |
| `ubereats_spend` | spending in a month or a year, your own share and the top stores |
| `ubereats_usual` | your own items, most often first |
| `ubereats_debts` | who still owes you, per person and per share |
| `ubereats_mark_paid` | marks a share paid or unpaid |
| `ubereats_set_person` | sets a friend's real name and the text their transfers carry |
| `ubereats_reconcile` | charges with no order, orders with no charge, orders waiting for a statement |
| `ubereats_status` | counts and the last runs |

Amounts in results are NT dollars. Only the 2 ledger tools write, and only to the local store.

## Configuration

| Variable | Sets | Default |
|----------|------|---------|
| `UBEREATS_DB` | the store | `~/.local/share/ubereats/ubereats.db` |
| `UBEREATS_START` | the first day read from mail and finance | `2026-09-01` |
| `UBEREATS_SAFARI_HOST` | the ssh host with the signed-in Safari | `workbench` |
| `FINANCE_URL` | the finance server | `https://finance.zyx.tw` |
| `FINANCE_TOKEN` | the finance machine token | `kilo-secrets get finance-token` |
| `SATCHEL_BIN` | the mail archive command | `satchel` |

## How it works

1. satchel syncs a mailbox and starts `ubereats.service`.
2. The run parses new Uber mail: Eats receipts, rides, Uber One and e-invoices.
3. When an Eats order lacks items, the run sends `scripts/fetch.py` over ssh to the Mac and reads Uber's order list there.
4. The run reads Uber charges from finance, pairs them with orders by a minimum-cost assignment, and writes notes.

Uber's web API sits behind a bot check that only the Mac's browser session passes. So the read runs on the Mac, and the cookie never leaves it.

## Limits

- Uber's web API is internal and can change at any time.
- Items and shares need a signed-in Safari on the Mac. Without it, orders keep the mail's data and the run tells home once a day.
- Mail before the archive start has no receipt. Uber's order list fills in those orders.
- A repayment is matched only when its text names the friend and its amount is exact. Mark the rest with `ubereats_mark_paid`.

## For AI agents

Facts for coding agents and LLM tools. The rules for changing the code are in [AGENTS.md](AGENTS.md).

- **Summary**: kilo service that collects Uber receipts from the satchel mail archive, fills in items from Uber, matches orders to finance card charges and keeps group-order debts.
- **Type**: service (systemd user unit on kilo) with an MCP server
- **Interfaces**: MCP `ubereats` (stdio, `bun src/cli.ts mcp`); CLI `bun src/cli.ts run | detail | status`
- **Install**: `deploy/kilo/install.sh` on kilo
- **Run**: satchel starts `ubereats.service` after each sync
- **Verify**: `bun src/cli.ts status` and the `ubereats_reconcile` tool
- **Config**: `UBEREATS_DB`, `UBEREATS_START`, `UBEREATS_SAFARI_HOST`, `FINANCE_URL`, `FINANCE_TOKEN`, `SATCHEL_BIN`
- **Secrets**: the finance token in kilo-secrets; the Uber session stays in Safari on the Mac
- **Limits**: read only on Uber; writes to finance only a transaction note

## Version 1

Version 1 was a Claude Code plugin with 4 tools that read Uber on request. It is deprecated. Its last release is the `v0.1.0` tag.

## Development

```sh
bun install --frozen-lockfile
bun run check
```

The tests run offline with made-up mail, orders and charges. They never touch a real account.

## License

[MIT](LICENSE)
