// Read and small write operations behind the MCP tools. Amounts in results are NT dollars.
import type { Database } from "bun:sqlite"
import { START } from "./collect"
import { isSelf } from "./detail"
import { LAG } from "./match"

const twd = (cents: number) => Math.round(cents) / 100
const period = (p?: string) => {
  if (p && !/^\d{4}(-\d{2})?$/.test(p)) throw new Error("month must be YYYY or YYYY-MM")
  return p ? `${p}%` : "%"
}
const when = "coalesce(charged_at, placed_at)"

export function orders(db: Database, a: { month?: string; store?: string; kind?: string; limit?: number }) {
  const rows = db
    .query<any, [string, string, string, number]>(
      `select id, kind, store, ${when} as at, total, savings, card, method, group_order, creator, items, fees, finance_id, invoice
       from orders where ${when} like ? and store like ? and kind like ? and cancelled = 0 order by at desc limit ?`
    )
    .all(period(a.month), `%${a.store ?? ""}%`, a.kind ?? "%", Math.min(a.limit ?? 50, 500))
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    store: r.store,
    at: r.at,
    total: twd(r.total),
    savings: twd(r.savings),
    card: r.card,
    method: r.method,
    group_order: Boolean(r.group_order),
    // false: an order in someone else's group; its total is the whole group's and Loki paid its creator, not Uber.
    started_by_me: r.creator === null ? true : Boolean(r.creator),
    items: r.items ? JSON.parse(r.items) : null,
    fees: r.fees ? (JSON.parse(r.fees) as { label: string; amount: number }[]).map((f) => ({ ...f, amount: twd(f.amount) })) : null,
    finance_id: r.finance_id,
    invoice: r.invoice,
  }))
}

/** What Loki paid Uber: orders in someone else's group are paid by their creator and left out. */
export function spend(db: Database, a: { month?: string; top?: number }) {
  const p = period(a.month)
  const byKind = db
    .query<{ kind: string; n: number; total: number; savings: number }, [string]>(
      `select kind, count(*) as n, sum(total) as total, sum(savings) as savings from orders where ${when} like ? and cancelled = 0 and coalesce(creator, 1) = 1 group by kind`
    )
    .all(p)
  const stores = db
    .query<{ store: string; n: number; total: number }, [string, number]>(
      `select store, count(*) as n, sum(total) as total from orders where kind = 'eats' and ${when} like ? and cancelled = 0 and coalesce(creator, 1) = 1
       group by store order by n desc, total desc limit ?`
    )
    .all(p, a.top ?? 10)
  // What friends owe back is not Loki's spending: group orders he paid for count only his own share.
  const owed = db
    .query<{ owed: number | null }, [string]>(
      `select sum(s.amount) as owed from shares s join orders o on o.id = s.order_id where coalesce(o.charged_at, o.placed_at) like ?`
    )
    .get(p)?.owed ?? 0
  const total = byKind.reduce((s, k) => s + k.total, 0)
  return {
    period: a.month ?? "all",
    total: twd(total),
    own_share: twd(total - owed),
    friends_share: twd(owed),
    by_kind: byKind.map((k) => ({ kind: k.kind, orders: k.n, total: twd(k.total), savings: twd(k.savings) })),
    top_stores: stores.map((s) => ({ store: s.store, orders: s.n, total: twd(s.total) })),
  }
}

/** Loki's own items, most ordered first. */
export function usual(db: Database, a: { store?: string; month?: string; top?: number }) {
  const rows = db
    .query<{ store: string; items: string }, [string, string]>(
      `select store, items from orders where kind = 'eats' and cancelled = 0 and items is not null and store like ? and ${when} like ?`
    )
    .all(`%${a.store ?? ""}%`, period(a.month))
  const count = new Map<string, { store: string; title: string; times: number; qty: number; spent: number }>()
  for (const r of rows) {
    const people = JSON.parse(r.items) as { name: string; items: { title: string; qty: number; price: number }[] }[]
    const mine = people.length === 1 ? people[0] : people.find((p) => isSelf(p.name))
    for (const it of mine?.items ?? []) {
      const k = `${r.store}\u0000${it.title}`
      const c = count.get(k) ?? { store: r.store, title: it.title, times: 0, qty: 0, spent: 0 }
      c.times++
      c.qty += it.qty
      c.spent += it.price
      count.set(k, c)
    }
  }
  return [...count.values()]
    .sort((x, y) => y.times - x.times || y.spent - x.spent)
    .slice(0, a.top ?? 15)
    .map((c) => ({ ...c, spent: twd(c.spent) }))
}

export function debts(db: Database, a: { person?: string; include_paid?: boolean }) {
  const rows = db
    .query<any, [string, string, string]>(
      `select s.order_id, s.uber_name, p.real_name, s.items, s.amount, s.paid_at, s.paid_finance_id, s.note, o.store,
              coalesce(o.charged_at, o.placed_at) as at
       from shares s join orders o on o.id = s.order_id left join people p on p.uber_name = s.uber_name
       where (s.uber_name like ? or coalesce(p.real_name, '') like ?) and (? = 'all' or s.paid_at is null) order by at desc`
    )
    .all(`%${a.person ?? ""}%`, `%${a.person ?? ""}%`, a.include_paid ? "all" : "open")
  const people = new Map<string, { uber_name: string; real_name: string | null; open: number; shares: number }>()
  for (const r of rows) {
    const p = people.get(r.uber_name) ?? { uber_name: r.uber_name, real_name: r.real_name, open: 0, shares: 0 }
    p.shares++
    if (!r.paid_at) p.open += r.amount
    people.set(r.uber_name, p)
  }
  return {
    people: [...people.values()].sort((x, y) => y.open - x.open).map((p) => ({ ...p, open: twd(p.open) })),
    shares: rows.map((r) => ({
      order_id: r.order_id,
      uber_name: r.uber_name,
      real_name: r.real_name,
      store: r.store,
      at: r.at,
      items: r.items,
      amount: twd(r.amount),
      paid_at: r.paid_at,
      paid_finance_id: r.paid_finance_id,
      note: r.note,
    })),
  }
}

export function markPaid(db: Database, a: { order_id: string; uber_name: string; paid: boolean; date?: string; finance_id?: number; note?: string }) {
  if (a.date && !/^\d{4}-\d{2}-\d{2}$/.test(a.date)) throw new Error("date must be YYYY-MM-DD")
  const r = db
    .query("update shares set paid_at = ?, paid_finance_id = ?, note = coalesce(?, note) where order_id = ? and uber_name = ?")
    .run(a.paid ? (a.date ?? new Date().toISOString().slice(0, 10)) : null, a.paid ? (a.finance_id ?? null) : null, a.note ?? null, a.order_id, a.uber_name)
  if (!r.changes) throw new Error("no such share: take order_id and uber_name from ubereats_debts")
  return { updated: r.changes }
}

export function setPerson(db: Database, a: { uber_name: string; real_name?: string; note?: string }) {
  const r = db
    .query("update people set real_name = coalesce(?, real_name), note = coalesce(?, note) where uber_name = ?")
    .run(a.real_name ?? null, a.note ?? null, a.uber_name)
  if (!r.changes) throw new Error("no such person: take uber_name from ubereats_debts")
  return { updated: r.changes }
}

/**
 * Both ways: charges with no order, and orders with no charge. An order counts
 * as unmatched only once its card's account has rows past the order day plus
 * the lag; before that it is pending.
 */
export function report(db: Database) {
  const charges = db
    // A card notice that names no merchant is only a candidate: unmatched, it is someone else's charge.
    .query<any, [string]>(
      `select finance_id, account, date, amount, description, provisional from charges
       where order_id is null and date >= ? and (description like '%優步%' or description like '%優食%' or lower(description) like '%uber%') order by date desc`
    )
    .all(START)
  const latest = new Map(
    // Only statement rows say a period is closed: a notice row can come before the statement that covers older days.
    db.query<{ account: string; last: string }, []>("select account, max(date) as last from charges where provisional = 0 group by account").all().map((r) => [r.account, r.last])
  )
  const cardAccount = new Map(
    db
      .query<{ card: string; account: string }, []>(
        "select card, finance_account as account from orders where finance_id is not null and card is not null group by card, finance_account order by count(*)"
      )
      .all()
      .map((r) => [r.card, r.account])
  )
  const open = db
    .query<any, [string]>(
      `select id, kind, store, ${when} as at, total, card from orders where finance_id is null and cancelled = 0 and total > 0 and coalesce(creator, 1) = 1 and ${when} >= ? order by at desc`
    )
    .all(START)
  const unmatched: any[] = []
  const pending: any[] = []
  for (const o of open) {
    const account = o.card ? cardAccount.get(o.card) : undefined
    const last = account ? latest.get(account) : [...latest.values()].sort().at(-1)
    const due = new Date(Date.parse(o.at.slice(0, 10)) + LAG * 86400_000).toISOString().slice(0, 10)
    const row = { id: o.id, kind: o.kind, store: o.store, at: o.at, total: twd(o.total), card: o.card, account: account ?? null }
    if (last && last > due) unmatched.push(row)
    else pending.push(row)
  }
  const matched = db.query<{ n: number }, []>("select count(*) as n from orders where finance_id is not null").get()!.n
  return {
    since: START,
    matched,
    cards: Object.fromEntries(cardAccount),
    charges_without_order: charges.map((c) => ({ ...c, amount: twd(c.amount), provisional: Boolean(c.provisional) })),
    orders_without_charge: unmatched,
    orders_waiting_for_statement: pending,
  }
}

export function status(db: Database) {
  const n = (sql: string) => db.query<{ n: number }, []>(sql).get()!.n
  return {
    orders: n("select count(*) as n from orders"),
    eats_without_items: n("select count(*) as n from orders where kind = 'eats' and items is null"),
    unverified: n("select count(*) as n from orders where verified = 0 and message_id is not null"),
    open_shares: n("select count(*) as n from shares where paid_at is null"),
    last_runs: db.query<any, []>("select at, step, result from runs order by at desc limit 6").all().map((r) => ({ ...r, result: JSON.parse(r.result) })),
  }
}
