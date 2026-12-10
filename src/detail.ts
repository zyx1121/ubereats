// Items, fees and group-order shares from Uber's own order list. Uber sits behind a
// bot check that only the Mac's Safari session passes, so the read runs there:
// scripts/fetch.py goes over ssh on stdin and its JSON comes back on stdout. The
// session cookie never leaves the Mac. Read only; called only when there is mail
// news, never on a timer.
import type { Database } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { now } from "./store"

const FETCH = join(import.meta.dir, "..", "scripts", "fetch.py")

export type Person = { name: string; items: Item[] }
export type Item = { title: string; qty: number; price: number; options: string[] }
export type ApiOrder = {
  uuid: string
  store: string
  completedAt: string | null
  total: number
  cancelled: boolean
  creator: boolean
  group: boolean
  fees: { label: string; amount: number }[]
  people: Person[]
}

/** Runs the fetcher on the Mac. Throws Error("signed-out" | "challenge" | ...) on its error codes. */
export function fetchOrders(since: string): unknown[] {
  if (process.env.UBEREATS_FETCH_FILE) return (JSON.parse(readFileSync(process.env.UBEREATS_FETCH_FILE, "utf8")) as { orders: unknown[] }).orders
  let out: string
  try {
    out = execFileSync(
      process.env.UBEREATS_SSH_BIN ?? "ssh",
      [
        "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", process.env.UBEREATS_SAFARI_HOST ?? "workbench",
        // The Mac is Loki's: when it is busy (1-minute load 20 or more), wait for the next mail.
        `load=$(sysctl -n vm.loadavg | awk '{print int($2)}'); if [ "$load" -ge 20 ]; then echo '{"error": "busy"}'; exit 1; fi; ` +
          "PATH=/opt/homebrew/bin:$HOME/.local/bin:$PATH uv run -q --no-project --python 3.12 python - orders " + since.replace(/[^0-9-]/g, ""),
      ],
      { input: readFileSync(FETCH), maxBuffer: 64 * 1024 * 1024, timeout: 180_000 }
    ).toString()
  } catch (e) {
    const stdout = (e as { stdout?: Buffer }).stdout?.toString() ?? ""
    const code = /"error":\s*"([\w-]+)"/.exec(stdout)?.[1]
    throw new Error(code ?? "unreachable")
  }
  return (JSON.parse(out) as { orders: unknown[] }).orders
}

const cents = (raw: unknown) => (typeof raw === "number" ? Math.round(raw) : 0)

/** Paid options of an item, nested options included, each times its own quantity. */
function optionPrice(customizations: any[] | undefined): number {
  let sum = 0
  for (const c of customizations ?? [])
    for (const op of c?.childOptions?.options ?? []) sum += cents(op.price) * Number(op.quantity ?? 1) + optionPrice(op.childCustomizations)
  return sum
}

/** One entry of getPastOrdersV1 into what the store keeps. Prices there are cents; fee lines are whole dollars. */
export function toOrder(entry: any): ApiOrder | null {
  const o = entry?.order
  const b = o?.baseEaterOrder
  if (!b || typeof entry.uuid !== "string") return null
  const people: Person[] = (b.userGroupedItems ?? []).map((g: any) => ({
    name: String(g.displayName ?? "?"),
    items: (g.items ?? []).map((it: any) => ({
      title: String(it.title ?? ""),
      qty: Number(it.quantity ?? 1),
      // The line's price: (unit price + paid options) x quantity. Checked against the order's subtotal on every order Loki started.
      price: (cents(it.price) + optionPrice(it.customizations)) * Number(it.quantity ?? 1),
      options: (it.customizations ?? []).flatMap((c: any) => (c.childOptions?.options ?? []).map((x: any) => String(x.title ?? ""))).filter(Boolean),
    })),
  }))
  return {
    uuid: entry.uuid,
    store: String(o.storeInfo?.title ?? "").normalize("NFKC").trim(),
    completedAt: b.completedAt ?? null,
    total: cents(o.fareInfo?.totalPrice),
    cancelled: Boolean(b.isCancelled),
    creator: Boolean(b.isOrderCreator),
    group: people.length > 1,
    // Fee and discount lines only: the subtotal and the total are not fees.
    fees: (o.fareInfo?.checkoutInfo ?? [])
      .filter((c: any) => typeof c.rawValue === "number" && c.key !== "eats_fare.subtotal" && c.key !== "eats_fare.total")
      .map((c: any) => ({ label: String(c.label ?? c.key ?? ""), amount: Math.round(c.rawValue * 100) })),
    people,
  }
}

/** Loki's own line in a group: Uber marks it "(您本人)" or "(You)". */
export const isSelf = (name: string) => /\((您本人|您|You)\)/.test(name)
export const bareName = (name: string) => name.replace(/\s*\((您本人|您|You)\)\s*$/, "").trim()

/** The same store: one name starts with the other once spaces go ("測試早餐" and "測試早餐 (一號店)"). */
const same = (a: string, b: string) => {
  const x = a.normalize("NFKC").replace(/\s+/g, "")
  const y = b.normalize("NFKC").replace(/\s+/g, "")
  return x.length >= 2 && y.length >= 2 && (x.startsWith(y) || y.startsWith(x))
}
const minutes = (a: string, b: string) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 60_000

/** Folds Uber's order list into the store: joins mail orders by store, amount and time, adds orders no mail announced, and writes shares. */
export function merge(db: Database, orders: ApiOrder[]) {
  const counts = { joined: 0, added: 0, shares: 0 }
  const mailOnly = db
    .query<{ id: string; store: string; total: number; charged_at: string | null; placed_at: string | null }, []>(
      "select id, store, total, charged_at, placed_at from orders where kind = 'eats' and id like 'mail:%'"
    )
    .all()
  for (const o of orders) {
    let id = o.uuid
    const exists = db.query("select 1 from orders where id = ?").get(id)
    if (!exists && o.completedAt) {
      const match = mailOnly.find((m) => same(m.store, o.store) && m.total === o.total && minutes(m.charged_at ?? m.placed_at ?? "", o.completedAt!) < 180)
      if (match) {
        db.transaction(() => {
          db.query("update shares set order_id = ? where order_id = ?").run(id, match.id)
          db.query("update orders set id = ? where id = ?").run(id, match.id)
        })()
        mailOnly.splice(mailOnly.indexOf(match), 1)
        counts.joined++
      } else {
        // Uber knows an order the mail did not bring (before the archive, or a lost mail).
        db.query(
          "insert into orders (id, kind, store, placed_at, charged_at, total, updated_at) values (?, 'eats', ?, null, ?, ?, ?)"
        ).run(id, o.store, o.completedAt ? taipeiIso(o.completedAt) : null, o.total, now())
        counts.added++
      }
    }
    db.query(
      "update orders set items = ?, fees = ?, group_order = ?, creator = ?, cancelled = ?, updated_at = ? where id = ?"
    ).run(JSON.stringify(o.people), JSON.stringify(o.fees), o.group ? 1 : 0, o.creator ? 1 : 0, o.cancelled ? 1 : 0, now(), id)
    // Debts: only orders Loki started and paid for, never his own line, never twice.
    if (o.group && o.creator && !o.cancelled) {
      for (const p of o.people) {
        if (isSelf(p.name) || !p.items.length) continue
        const amount = p.items.reduce((s, it) => s + it.price, 0)
        const items = p.items.map((it) => `${it.qty}x ${it.title}`).join("; ")
        const r = db
          .query("insert into shares (order_id, uber_name, items, amount) values (?, ?, ?, ?) on conflict do nothing")
          .run(id, p.name, items, amount)
        db.query("insert into people (uber_name) values (?) on conflict do nothing").run(p.name)
        counts.shares += r.changes
      }
    }
  }
  return counts
}

/** A UTC instant as Taipei ISO with +08:00. */
export function taipeiIso(utc: string): string {
  const t = new Date(new Date(utc).getTime() + 8 * 3600_000)
  return t.toISOString().slice(0, 19) + "+08:00"
}

/** Fetch errors that mean Uber was never asked: the Mac was busy, asleep or not reachable. */
const NOT_ASKED = new Set(["busy", "unreachable", "network"])

/** Reads of the order list an order gets before it is left as it is. */
export const DETAIL_TRIES = 3

/** The day to read the order list back to, or null when no order still waits for it. */
export function wanted(db: Database): string | null {
  const row = db
    .query<{ since: string | null }, [number]>(
      "select min(coalesce(charged_at, placed_at)) as since from orders where kind = 'eats' and items is null and detail_tries < ?"
    )
    .get(DETAIL_TRIES)
  if (!row?.since) return null
  const d = new Date(new Date(row.since).getTime() - 2 * 86400_000)
  return d.toISOString().slice(0, 10)
}

export function detail(db: Database, opts: { since?: string; force?: boolean } = {}) {
  const since = opts.since ?? wanted(db)
  if (!since && !opts.force) return { skipped: "nothing-pending" }
  // A try counts only when Uber answered (or refused): a Mac that is asleep, busy or offline costs no try.
  const count = () => db.query("update orders set detail_tries = detail_tries + 1 where kind = 'eats' and items is null").run()
  let raw: unknown[]
  try {
    raw = fetchOrders(since ?? "2026-01-01")
  } catch (e) {
    if (!NOT_ASKED.has((e as Error).message)) count()
    throw e
  }
  const orders = raw.map(toOrder).filter((o): o is ApiOrder => o !== null)
  const merged = merge(db, orders)
  count()
  return { fetched: orders.length, ...merged }
}
