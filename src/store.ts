// The one store: a SQLite file on kilo. Amounts are integer cents; times are ISO with +08:00.
import { Database } from "./db"
import { chmodSync, existsSync, mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const DB_PATH = process.env.UBEREATS_DB ?? join(homedir(), ".local/share/ubereats/ubereats.db")

const SCHEMA = `
create table if not exists orders (
  id text primary key,            -- eats: Uber's order uuid, or 'mail:<xid>' until the order list names it; ride and membership: the mail id
  kind text not null,             -- eats | ride | membership
  store text not null,
  placed_at text,
  charged_at text,
  total integer not null,
  savings integer not null default 0,
  card text,                      -- last 4 digits of the card charged
  method text,                    -- e.g. "Apple Pay Mastercard"
  fees text,                      -- JSON [{label, amount}] from Uber's order list or the e-invoice
  items text,                     -- JSON [{name, items: [{title, qty, price, options}]}] per person
  group_order integer not null default 0,
  creator integer,                -- 1 when the account owner started the order
  cancelled integer not null default 0,
  xid text unique,                -- the receipt mail's xid
  message_id text,
  verified integer not null default 0,  -- the mail passed the Outlook gate
  invoice text,
  finance_id integer,
  finance_account text,
  note text,                      -- the note this tool last wrote on the finance row
  note_finance_id integer,        -- the finance row that note sits on
  detail_tries integer not null default 0,  -- reads of Uber's order list that did not fill this order
  updated_at text not null
);
create table if not exists shares (
  order_id text not null references orders(id),
  uber_name text not null,
  items text not null,
  amount integer not null,
  paid_at text,
  paid_finance_id integer,
  note text,
  primary key (order_id, uber_name)
);
create table if not exists people (
  uber_name text primary key,
  real_name text,
  note text
);
create table if not exists mails (
  message_id text primary key,
  kind text not null,
  status text not null,          -- done | skipped | failed
  reason text,
  copies text,                   -- where the archive held it when last read
  tries integer not null default 1,
  at text not null
);
create table if not exists charges (
  finance_id integer primary key,
  account text not null,
  date text not null,
  amount integer not null,
  description text not null,
  provisional integer not null,
  note text,
  order_id text,
  seen_at text not null
);
create table if not exists runs (
  at text primary key,
  step text not null,
  result text not null
);
`

export function open(path = DB_PATH): Database {
  if (path !== ":memory:") {
    const dir = dirname(path)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
  }
  const db = new Database(path)
  db.exec("pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;")
  db.exec(SCHEMA)
  // Stores made before note_finance_id: the note sits on the row the order is linked to.
  if (!db.query<{ name: string }, []>("select name from pragma_table_info('orders')").all().some((c) => c.name === "note_finance_id")) {
    db.exec("alter table orders add column note_finance_id integer; update orders set note_finance_id = finance_id where note is not null and note != ''")
  }
  if (path !== ":memory:") chmodSync(path, 0o600)
  return db
}

export const now = () => new Date().toISOString()

/** Mail before this is not read: the archive starts here. */
export const START = process.env.UBEREATS_START ?? "2026-09-01"

export function logRun(db: Database, step: string, result: unknown) {
  db.query("insert or replace into runs (at, step, result) values (?, ?, ?)").run(now(), step, JSON.stringify(result))
}
