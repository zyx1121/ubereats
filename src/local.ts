// The npm package @zyx1121/ubereats: Uber and Uber Eats receipts from the person's own
// mailbox, on their own machine. No account, no Uber login, nothing sent anywhere.
//
//   npx -y @zyx1121/ubereats          MCP server on stdio (what a client starts)
//   npx -y @zyx1121/ubereats init     choose the mail source; an IMAP password is asked here only
//   npx -y @zyx1121/ubereats sync     read new receipt mail now and print the counts
//
// stdout carries only MCP messages in server mode; logs go to stderr.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import type { Database } from "./db"
import { localDebts, localMarkPaid, localOrders, localStatus, spend, split, usualStores } from "./ledger"
import { fromUber, read, sourceKey, sourceOf, stamp, type Source } from "./mailbox"
import { parse, readMail } from "./parse"
import { month, obj, serve, type Server, type Tool } from "./rpc"
import { save } from "./save"
import { logRun, now, open } from "./store"

declare const VERSION: string // set by the build; "dev" from source
const version = typeof VERSION === "string" ? VERSION : "dev"

/** One fixed directory per person for the store and the settings. UBEREATS_DATA moves it. */
export function dataDir(env = process.env, platform = process.platform, home = homedir()): string {
  if (env.UBEREATS_DATA) return env.UBEREATS_DATA
  if (platform === "win32") return join(env.LOCALAPPDATA || join(home, "AppData", "Local"), "ubereats-mcp")
  if (platform === "darwin") return join(home, "Library", "Application Support", "ubereats-mcp")
  return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "ubereats-mcp")
}

type Config = { mail?: string; imap_password?: string; since?: string }

function config(dir: string): Config {
  const file = join(dir, "config.json")
  const saved: Config = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}
  return {
    mail: process.env.UBEREATS_MAIL ?? saved.mail,
    imap_password: process.env.UBEREATS_IMAP_PASSWORD ?? saved.imap_password,
    since: process.env.UBEREATS_SINCE ?? saved.since,
  }
}

const UBER = /(^|\.)(uber\.com|uberegui\.com)$/i

export type Synced = { read: number; orders: number; invoices: number; skipped: number; failed: number; known: number; unchanged?: boolean }

type LastSync = { at: string; source?: string; stamp?: string | null; since?: string | null }

/** Read the mail source once: every Uber mail not read before becomes an order. Safe to repeat. */
export async function sync(db: Database, source: Source, sinceText?: string): Promise<Synced> {
  const count: Synced = { read: 0, orders: 0, invoices: 0, skipped: 0, failed: 0, known: 0 }
  const key = sourceKey(source)
  const fileStamp = stamp(source)
  // The last sync of this same source: another folder or mailbox read before says nothing about this one.
  const last = db
    .query<{ at: string; result: string }, []>("select at, result from runs where step = 'sync' order by at desc limit 50")
    .all()
    .map((r): LastSync => ({ at: r.at, ...JSON.parse(r.result) }))
    .find((r) => r.source === key)
  const record = (extra: object = {}) => logRun(db, "sync", { ...count, ...extra, source: key, stamp: fileStamp, since: sinceText ?? null })
  if (last && fileStamp && last.stamp === fileStamp && (last.since ?? null) === (sinceText ?? null)) {
    count.unchanged = true
    record()
    return count
  }
  const seen = db.query<{ status: string }, [string]>("select status from mails where message_id = ?")
  const mark = db.query("insert or replace into mails (message_id, kind, status, reason, copies, tries, at) values (?, ?, ?, ?, ?, ?, ?)")
  // IMAP asks only for mail since the last sync of this mailbox, less 2 days for late delivery.
  const since = sinceText ? new Date(sinceText) : last ? new Date(Date.parse(last.at) - 2 * 86400_000) : null
  for await (const m of read(source, since)) {
    if (!fromUber(m.raw)) continue
    let mail
    try {
      mail = await readMail(m.raw)
    } catch {
      count.failed++
      continue
    }
    const domain = mail.from.split("@")[1] ?? ""
    if (!UBER.test(domain)) continue
    const id = (mail.headers["message-id"] ?? m.where).replace(/^<|>$/g, "")
    if (seen.get(id)) {
      count.known++
      continue
    }
    if (sinceText && mail.headers.date && Date.parse(mail.headers.date) < Date.parse(sinceText)) continue
    count.read++
    try {
      const parsed = parse(mail)
      const kind = save(db, parsed, id, false)
      if (kind === "skip") count.skipped++
      else if (kind === "invoice") count.invoices++
      else count.orders++
      mark.run(id, parsed.kind, kind === "skip" ? "skipped" : "done", parsed.kind === "skip" ? parsed.why : null, null, 1, now())
    } catch (e) {
      count.failed++
      mark.run(id, "unknown", "failed", String((e as Error).message).slice(0, 200), null, 1, now())
    }
  }
  record()
  return count
}

const INSTRUCTIONS = `Uber and Uber Eats receipts from the person's own mailbox, read on their machine. Amounts are NT dollars; times are Taipei.
- The receipts are Uber Taiwan's Traditional Chinese mails. They give the store, the total, the savings, the card and the time of each order, not the items.
- ubereats_sync reads new receipt mail now. Other tools sync first when the last sync is over 15 minutes old.
- ubereats_spend and ubereats_orders answer what was spent where; ubereats_usual lists the usual stores.
- The split ledger is what the person tells you: ubereats_split records who owes what for an order, ubereats_debts shows who still owes, ubereats_mark_paid settles a share. Ask the person before you split or mark paid.
- Nothing here orders, pays, sends mail or contacts Uber.`

export type SyncState = { mail: string; error: string | null }

const NO_MAIL = "No mailbox is set. Run `npx -y @zyx1121/ubereats init` in a terminal, or set UBEREATS_MAIL."

export function tools(fresh: () => Promise<unknown>, doSync: () => Promise<unknown>, state: SyncState = { mail: "not set", error: null }): Tool[] {
  // A read answers from the store, but says why the store may be stale or empty.
  const after = (fn: (db: Database, a: any) => unknown) => async (db: Database, a: any) => {
    await fresh()
    if (state.mail === "not set" && !db.query<{ n: number }, []>("select count(*) as n from orders").get()!.n) throw new Error(NO_MAIL)
    const result = fn(db, a)
    return state.error && result && typeof result === "object" && !Array.isArray(result) ? { ...result, sync_error: state.error } : result
  }
  return [
    {
      name: "ubereats_sync",
      description: "Read new Uber receipt mail from the configured mailbox now. Returns how many mails became orders, were known already, skipped or failed.",
      inputSchema: obj({}),
      run: () => doSync(),
      readOnly: false,
    },
    {
      name: "ubereats_orders",
      description: "Orders newest first: Eats orders (store, total, savings, card, Uber's fees from the e-invoice), rides and Uber One charges. Amounts in NT dollars.",
      inputSchema: obj({ month, store: { type: "string" }, kind: { type: "string", enum: ["eats", "ride", "membership"] }, limit: { type: "integer", minimum: 1, maximum: 500 } }),
      run: after(localOrders),
      readOnly: true,
    },
    {
      name: "ubereats_spend",
      description: "Spending on Uber in a period: total, your own share (amounts others owe from ubereats_split are taken out), totals per kind and the top stores.",
      inputSchema: obj({ month, top: { type: "integer", minimum: 1, maximum: 50 } }),
      run: after(spend),
      readOnly: true,
    },
    {
      name: "ubereats_usual",
      description: "The stores you order from most, with the number of orders, the spend, the average and the last order. Receipt mail has no items, so this is per store.",
      inputSchema: obj({ month, top: { type: "integer", minimum: 1, maximum: 100 } }),
      run: after(usualStores),
      readOnly: true,
    },
    {
      name: "ubereats_split",
      description:
        "Record who owes you for an order: shares [{name, amount}] in NT dollars, or names to split the total evenly with you (include_me, default true). Splitting the same order again replaces its unpaid shares.",
      inputSchema: obj(
        {
          order_id: { type: "string", description: "From ubereats_orders." },
          shares: { type: "array", items: obj({ name: { type: "string", maxLength: 100 }, amount: { type: "number", exclusiveMinimum: 0 } }, ["name", "amount"]) },
          names: { type: "array", items: { type: "string", maxLength: 100 } },
          include_me: { type: "boolean" },
          note: { type: "string", maxLength: 200 },
        },
        ["order_id"]
      ),
      run: split,
      readOnly: false,
    },
    {
      name: "ubereats_debts",
      description: "Who still owes you from your splits: the open total per person and each share. Filter by name; include_paid shows settled shares too.",
      inputSchema: obj({ person: { type: "string" }, include_paid: { type: "boolean" } }),
      run: localDebts,
      readOnly: true,
    },
    {
      name: "ubereats_mark_paid",
      description: "Mark one share paid, or unpaid with paid=false. Take order_id and name from ubereats_debts.",
      inputSchema: obj(
        { order_id: { type: "string" }, name: { type: "string" }, paid: { type: "boolean" }, date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" }, note: { type: "string", maxLength: 200 } },
        ["order_id", "name", "paid"]
      ),
      run: localMarkPaid,
      readOnly: false,
    },
    {
      name: "ubereats_status",
      description: "Counts (orders, rides, open shares, mails read, unreadable mails) and the last sync.",
      inputSchema: obj({}),
      run: (db: Database) => ({ mail: state.mail, sync_error: state.error, ...localStatus(db) }),
      readOnly: true,
    },
  ]
}

/** The MCP server: syncs once at start, then when a read finds the last sync over 15 minutes old. */
export function server(db: Database, source: Source | null, since?: string): Server {
  let running: Promise<Synced> | null = null
  let lastAt = 0
  const state: SyncState = { mail: source ? source.kind : "not set", error: null }
  const doSync = async () => {
    if (!source) throw new Error(NO_MAIL)
    running ??= sync(db, source, since)
      .then(
        (r) => {
          state.error = null
          return r
        },
        (e: Error) => {
          state.error = e.message
          throw e
        }
      )
      .finally(() => {
        running = null
        lastAt = Date.now()
      })
    return running
  }
  const fresh = async () => {
    if (source && Date.now() - lastAt > 15 * 60_000) await doSync().catch((e) => console.error(`ubereats sync: ${e.message}`))
  }
  if (source) void fresh()
  return { name: "ubereats", version, instructions: INSTRUCTIONS, tools: tools(fresh, doSync, state) }
}

function ask(q: string, hidden = false): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true })
  if (hidden) {
    const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream }
    out._writeToOutput = (s: string) => {
      if (s.includes(q)) out.output.write(s)
    }
  }
  return new Promise((resolve) =>
    rl.question(q, (a) => {
      rl.close()
      if (hidden) process.stderr.write("\n")
      resolve(a.trim())
    })
  )
}

async function init(dir: string) {
  console.error(`ubereats ${version}: choose where your Uber receipt mail is. Settings go to ${join(dir, "config.json")} (mode 600).`)
  console.error("  a folder of .eml files, an mbox file (for example from Google Takeout), or imaps://you%40example.com@imap.example.com/INBOX")
  const mail = await ask("Mail source: ")
  let password: string | undefined
  if (/^imaps?:/i.test(mail)) password = await ask("IMAP app password (hidden; use an app password, not your main one): ", true)
  const source = sourceOf(mail, password)!
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = open(join(dir, "ubereats.db"))
  console.error("Reading Uber mail now...")
  const r = await sync(db, source)
  const file = join(dir, "config.json")
  writeFileSync(file, JSON.stringify({ mail, ...(password ? { imap_password: password } : {}) }, null, 2), { mode: 0o600 })
  chmodSync(file, 0o600)
  console.error(`Done: ${r.orders} orders, ${r.invoices} e-invoices, ${r.skipped} other Uber mails, ${r.failed} unreadable.`)
  console.error("Add it to your client, for example: claude mcp add --scope user --transport stdio ubereats -- npx -y @zyx1121/ubereats")
}

export async function main(argv: string[]) {
  const cmd = argv[0] ?? "mcp"
  const dir = dataDir()
  if (cmd === "--version") return console.log(version)
  if (cmd === "--help" || cmd === "help") {
    return console.log(`@zyx1121/ubereats ${version}: an MCP server over stdio for Uber receipts in your own mail.
  init   choose the mail source (a folder of .eml files, an mbox file or imaps://)
  sync   read new receipt mail now
Data and settings: ${dir} (set UBEREATS_DATA to move them). Docs: https://github.com/zyx1121/ubereats`)
  }
  if (cmd === "init") return init(dir)
  const cfg = config(dir)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = open(join(dir, "ubereats.db"))
  const source = sourceOf(cfg.mail, cfg.imap_password)
  if (cmd === "sync") {
    if (!source) throw new Error("No mailbox is set: run init first, or set UBEREATS_MAIL.")
    return console.log(JSON.stringify(await sync(db, source, cfg.since)))
  }
  if (cmd !== "mcp") {
    console.error("usage: ubereats [init | sync | --help]")
    process.exit(2)
  }
  console.error(`ubereats ${version} on stdio, data in ${dir}, mail ${source ? source.kind : "not set"}`)
  await serve(db, server(db, source, cfg.since))
}
