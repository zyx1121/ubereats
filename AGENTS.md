# ubereats

Two products from one source. Read [README.md](README.md) first.

- The npm package `@zyx1121/ubereats`: a stdio MCP server that reads anyone's own receipt mail on their machine. Entry `src/bin.ts`, built to `dist/ubereats.js` for Node.
- The owner's hosted Bun service on kilo with its own MCP server. Entry `src/cli.ts`.

## Layout

- `src/parse.ts`: Uber mail to orders, rides, Uber One charges and e-invoices. Pure.
- `src/gate.ts`: whether an Outlook copy really came from Uber. Adapted from zyx-tw/finance `ingest/mail.ts`; change the logic there first.
- `src/save.ts`: one parsed mail into the store. Shared by both products.
- `src/collect.ts`: the satchel archive into the store (hosted).
- `src/mailbox.ts`: the person's own mail for the npm package: a folder of .eml files, an mbox file or IMAP, read only.
- `src/local.ts`, `src/ledger.ts` and `src/bin.ts`: the npm package's sync, tools and command.
- `src/db.ts`: `node:sqlite` with the small API both products use. `src/rpc.ts`: JSON-RPC over stdio for a list of tools.
- `src/detail.ts` and `scripts/fetch.py`: Uber's order list, read on the Mac over ssh.
- `src/ride.ts` and `scripts/ride.py`: ride fares (hosted tool `ubereats_ride_estimate`), read on the Mac over ssh in headless Chrome.
- `src/match.ts`: orders to charges. Pure. `src/reconcile.ts` runs it against finance and settles repayments.
- `src/query.ts` and `src/mcp.ts`: the hosted MCP tools. `src/cli.ts`: the hosted entry point.
- `deploy/kilo/`: the unit, the satchel triggers and the install script.

## Rules

- No code orders food, requests or reserves a ride, touches a cart or pays. Uber is read only. No code sends mail.
- The npm package never imports `collect.ts`, `detail.ts`, `reconcile.ts`, `mcp.ts` or `cli.ts`, and its bundle names no owner, host or service of the owner (the test in `tests/local.test.ts` and the `grep` in CI check it).
- The npm package opens IMAP read only and never prints, logs or returns the password.
- Never handle the Uber password. The session cookie stays on the Mac: `fetch.py` and `ride.py` read it into memory and never print or write it.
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
bun run build && UBEREATS_DATA=$(mktemp -d) UBEREATS_MAIL=<a folder of made-up .eml> node dist/ubereats.js sync
```

IMAP against a fake server (GreenMail) runs on the sandbox; the steps are in `~/p/zyx1121/ubereats/kit/README.md` there.

Against real data on kilo, use a scratch store and no writes:

```sh
UBEREATS_DB=$(mktemp -d)/t.db bun src/cli.ts run --no-write --no-notify
```
