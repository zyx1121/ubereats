# ubereats

A Bun service on kilo with an MCP server. Read [README.md](README.md) first.

## Layout

- `src/parse.ts`: Uber mail to orders, rides, Uber One charges and e-invoices. Pure.
- `src/gate.ts`: whether an Outlook copy really came from Uber. Adapted from zyx-tw/finance `ingest/mail.ts`; change the logic there first.
- `src/collect.ts`: the satchel archive into the store.
- `src/detail.ts` and `scripts/fetch.py`: Uber's order list, read on the Mac over ssh.
- `src/match.ts`: orders to charges. Pure. `src/reconcile.ts` runs it against finance and settles repayments.
- `src/query.ts` and `src/mcp.ts`: the MCP tools. `src/cli.ts`: the entry point.
- `deploy/kilo/`: the unit, the satchel triggers and the install script.

## Rules

- No code orders food, touches a cart or pays. Uber is read only.
- Never handle the Uber password. The session cookie stays on the Mac: `fetch.py` reads it into memory and never prints it.
- The Mac is the owner's machine. Read Uber only when there is mail news or a person asks. Never on a timer, never more than one batch at a time, and not when its load is 20 or more. Never walk its home directory or iCloud.
- Write to finance only through its API, only a transaction's `note`, and only over an empty note or the note this tool wrote last.
- Friends' names and shares stay in the store on kilo and in finance. Logs and home messages carry counts only.
- A run is safe to repeat. A share is never added twice; paid states and names are kept.
- Amounts are integer cents in the store; MCP results give NT dollars. Times are Taipei with `+08:00`.
- Mail that fails the Outlook gate still becomes an order (`verified = 0`), but only a card charge that matches it gets a note.
- Tests use made-up data. Real mail, orders and charges never go in git.
- Repository documents and code comments are English.

## Verify

```sh
bun install --frozen-lockfile
bun run check
```

Against real data on kilo, use a scratch store and no writes:

```sh
UBEREATS_DB=$(mktemp -d)/t.db bun src/cli.ts run --no-write --no-notify
```
