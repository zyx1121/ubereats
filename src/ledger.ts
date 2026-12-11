// What the npm package adds on top of query.ts. Receipt mail names the store, the total, the
// card and the time, but not the items, so "usual" is the usual stores and the split ledger
// is filled in by the person: who shares an order and how much each owes.
import type { Database } from "./db"
import { debts, markPaid, orders, spend } from "./query"

const twd = (cents: number) => Math.round(cents) / 100
const cents = (twdAmount: number) => Math.round(twdAmount * 100)
const when = "coalesce(charged_at, placed_at)"

/** The stores ordered from most often, with the spend and the last order. */
export function usualStores(db: Database, a: { month?: string; top?: number }) {
  if (a.month && !/^\d{4}(-\d{2})?$/.test(a.month)) throw new Error("month must be YYYY or YYYY-MM")
  return db
    .query<{ store: string; n: number; total: number; last: string }, [string, number]>(
      `select store, count(*) as n, sum(total) as total, max(${when}) as last from orders
       where kind = 'eats' and cancelled = 0 and ${when} like ? group by store order by n desc, total desc limit ?`
    )
    .all(a.month ? `${a.month}%` : "%", Math.min(a.top ?? 15, 100))
    .map((r) => ({ store: r.store, orders: r.n, total: twd(r.total), average: twd(r.total / r.n), last_order: r.last }))
}

/** Orders without the hosted service's finance and item fields. */
export function localOrders(db: Database, a: { month?: string; store?: string; kind?: string; limit?: number }) {
  return orders(db, a).map(({ items, finance_id, started_by_me, group_order, ...o }) => o)
}

export { spend }

/**
 * Split one order: each named person owes an amount. With `names` only, the total is split
 * evenly among them and you (include_me, default true). Splitting the same order again replaces
 * its unpaid shares; paid ones are kept.
 */
export function split(db: Database, a: { order_id: string; shares?: { name: string; amount: number }[]; names?: string[]; include_me?: boolean; note?: string }) {
  const order = db.query<{ id: string; total: number; store: string }, [string]>("select id, total, store from orders where id = ? and cancelled = 0").get(a.order_id)
  if (!order) throw new Error("no such order: take order_id from ubereats_orders")
  if (!a.shares?.length && !a.names?.length) throw new Error("give shares [{name, amount}] or names")
  // Paid shares stay as they are: a name that already paid keeps its share, and what it paid counts against the total.
  let paid: { uber_name: string; amount: number }[] = []
  db.transaction(() => {
    const kept = db
      .query<{ uber_name: string; amount: number }, [string]>("select uber_name, amount from shares where order_id = ? and paid_at is not null")
      .all(order.id)
    let shares: { name: string; amount: number }[]
    if (a.shares?.length) {
      shares = a.shares.map((s) => ({ name: s.name.trim(), amount: cents(s.amount) }))
    } else {
      // An even split divides what is still unpaid, not the whole total.
      const people = a.names!.map((n) => n.trim()).filter(Boolean)
      const parts = people.length + (a.include_me === false ? 0 : 1)
      const each = Math.floor((order.total - kept.reduce((s, k) => s + k.amount, 0)) / parts)
      shares = people.map((name) => ({ name, amount: each }))
    }
    if (shares.some((s) => !s.name || !(s.amount > 0))) throw new Error("every share needs a name and an amount over 0")
    if (new Set(shares.map((s) => s.name)).size !== shares.length) throw new Error("a name appears twice")
    const owed = shares.reduce((s, x) => s + x.amount, 0)
    const settled = shares.filter((s) => kept.some((k) => k.uber_name === s.name)).map((s) => s.name)
    if (settled.length) throw new Error(`already paid on this order: ${settled.join(", ")}. Mark the share unpaid first, or leave the name out`)
    const keptTotal = kept.reduce((s, k) => s + k.amount, 0)
    if (keptTotal + owed > order.total)
      throw new Error(`the shares (${twd(owed)}) and the paid shares (${twd(keptTotal)}) are more than the order total (${twd(order.total)})`)
    db.query("delete from shares where order_id = ? and paid_at is null").run(order.id)
    for (const s of shares) {
      db.query("insert into people (uber_name) values (?) on conflict do nothing").run(s.name)
      db.query("insert into shares (order_id, uber_name, items, amount, note) values (?, ?, '', ?, ?)").run(order.id, s.name, s.amount, a.note ?? null)
    }
    paid = kept
  })()
  const saved = db
    .query<{ uber_name: string; amount: number; paid_at: string | null }, [string]>("select uber_name, amount, paid_at from shares where order_id = ? order by rowid")
    .all(order.id)
  const all = saved.reduce((s, x) => s + x.amount, 0)
  return {
    order_id: order.id,
    store: order.store,
    total: twd(order.total),
    shares: saved.map((s) => ({ name: s.uber_name, amount: twd(s.amount), paid: s.paid_at !== null })),
    kept_paid: paid.length,
    yours: twd(order.total - all),
  }
}

/** Who still owes you, per person and per share. */
export function localDebts(db: Database, a: { person?: string; include_paid?: boolean }) {
  const d = debts(db, a)
  return {
    people: d.people.map((p) => ({ name: p.uber_name, open: p.open, shares: p.shares })),
    shares: d.shares.map((s) => ({ order_id: s.order_id, name: s.uber_name, store: s.store, at: s.at, amount: s.amount, paid_at: s.paid_at, note: s.note })),
  }
}

export function localMarkPaid(db: Database, a: { order_id: string; name: string; paid: boolean; date?: string; note?: string }) {
  return markPaid(db, { order_id: a.order_id, uber_name: a.name, paid: a.paid, date: a.date, note: a.note })
}

export function localStatus(db: Database) {
  const n = (sql: string) => db.query<{ n: number }, []>(sql).get()!.n
  const last = db.query<{ at: string; result: string }, []>("select at, result from runs where step = 'sync' order by at desc limit 1").get()
  return {
    orders: n("select count(*) as n from orders"),
    eats: n("select count(*) as n from orders where kind = 'eats'"),
    rides: n("select count(*) as n from orders where kind = 'ride'"),
    open_shares: n("select count(*) as n from shares where paid_at is null"),
    mails_read: n("select count(*) as n from mails"),
    unreadable: n("select count(*) as n from mails where status = 'failed'"),
    last_sync: last ? { at: last.at, ...JSON.parse(last.result) } : null,
  }
}
