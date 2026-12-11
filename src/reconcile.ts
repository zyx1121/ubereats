// Orders against finance: each order to its card charge, notes on matched rows,
// and group-order repayments to the debts they settle.
import type { Database } from "./db"
import { START } from "./collect"
import { rows as financeRows, setNote, type Row } from "./finance"
import { assign, learnCards, noteFor, type Charge, type Order } from "./match"
import { now } from "./store"

/** Finance rows that may be an Uber charge: the merchant text says Uber, or a card notice names no merchant. */
export const namesUber = (r: Row) => /優步|優食|uber/i.test(`${r.description} ${r.merchant ?? ""}`)

export const isUberCharge = (r: Row) => r.amount < 0 && (namesUber(r) || (Boolean(r.provisional) && /^國泰刷卡/.test(r.description)))

const day = (iso: string | null) => (iso ?? "").slice(0, 10)

export type Reconciled = { charges: number; matched: number; notes: number; repaid: number; cards: Record<string, string> }

export async function reconcile(db: Database, opts: { write?: boolean; rows?: Row[]; setNote?: (id: number, note: string) => Promise<unknown> } = {}): Promise<Reconciled> {
  const write = opts.write ?? true
  const put = opts.setNote ?? setNote
  const all = opts.rows ?? (await financeRows(START))
  const charges: Charge[] = all
    .filter(isUberCharge)
    .map((r) => ({ id: r.id, account: r.account_id, date: r.date, amount: r.amount, description: r.description, provisional: Boolean(r.provisional) }))
  const orders = db
    .query<{ id: string; kind: string; store: string; charged_at: string | null; placed_at: string | null; total: number; card: string | null }, []>(
      // An order in someone else's group is paid by its creator: no charge of Loki's to find.
      "select id, kind, store, charged_at, placed_at, total, card from orders where cancelled = 0 and total > 0 and coalesce(creator, 1) = 1"
    )
    .all()
    .map((o): Order => ({ id: o.id, kind: o.kind, store: o.store, day: day(o.charged_at ?? o.placed_at), total: o.total, card: o.card }))
  // Pass 1 learns which account each card is; pass 2 matches with that known.
  const cards = learnCards(orders, charges, assign(orders, charges))
  const pairs = assign(orders, charges, cards)
  const byCharge = new Map(pairs.map((p) => [p.charge, p.order]))
  const rowById = new Map(all.map((r) => [r.id, r]))

  // Notes this tool wrote earlier, with the row each sits on. The row is stored apart from the
  // link, which is rebuilt on every run, even one that writes nothing.
  const before = db
    .query<{ id: string; finance_id: number; note: string }, []>(
      "select id, note_finance_id as finance_id, note from orders where note_finance_id is not null and note is not null and note != ''"
    )
    .all()

  db.transaction(() => {
    db.query("delete from charges").run()
    const put = db.query(
      "insert into charges (finance_id, account, date, amount, description, provisional, note, order_id, seen_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    for (const c of charges) put.run(c.id, c.account, c.date, c.amount, c.description, c.provisional ? 1 : 0, rowById.get(c.id)?.note ?? null, byCharge.get(c.id) ?? null, now())
    db.query("update orders set finance_id = null, finance_account = null").run()
    const link = db.query("update orders set finance_id = ?, finance_account = ? where id = ?")
    for (const p of pairs) link.run(p.charge, rowById.get(p.charge)!.account_id, p.order)
  })()

  // Notes: only on an empty note or on the one this tool wrote last.
  let notes = 0
  if (write) {
    // An order that lost its row: clear our note there, but only while it is still exactly ours.
    const now = new Map(pairs.map((p) => [p.order, p.charge]))
    for (const o of before) {
      if (now.get(o.id) === o.finance_id) continue
      const old = rowById.get(o.finance_id)
      if (old && (old.note ?? "") === o.note) {
        await put(o.finance_id, "")
        old.note = ""
      }
      db.query("update orders set note = null, note_finance_id = null where id = ?").run(o.id)
    }
    const matched = db
      .query<{ id: string; kind: string; store: string; items: string | null; group_order: number; finance_id: number; note: string | null }, []>(
        "select id, kind, store, items, group_order, finance_id, note from orders where finance_id is not null"
      )
      .all()
    for (const o of matched) {
      const want = noteFor(o)
      const row = rowById.get(o.finance_id)
      // A notice with no merchant is paired but not written on: wait until the row names Uber.
      if (!row || !namesUber(row)) continue
      const current = row.note ?? ""
      if (current === want) {
        db.query("update orders set note = ?, note_finance_id = ? where id = ?").run(want, o.finance_id, o.id)
        continue
      }
      if (current !== "" && current !== o.note) continue
      await put(o.finance_id, want)
      db.query("update orders set note = ?, note_finance_id = ? where id = ?").run(want, o.finance_id, o.id)
      notes++
    }
  }

  const repaid = settle(db, all)
  return { charges: charges.length, matched: pairs.length, notes, repaid, cards: Object.fromEntries(cards) }
}

/**
 * Repayments: money coming in whose text names a friend (real name or the
 * account hint in people) settles that friend's oldest open shares, when the
 * amount equals one share or the sum of the oldest ones. Anything else is left
 * for a person to mark.
 */
export function settle(db: Database, all: Row[]): number {
  const people = db
    .query<{ uber_name: string; real_name: string | null; note: string | null }, []>("select uber_name, real_name, note from people")
    .all()
  const used = new Set(
    db.query<{ id: number }, []>("select paid_finance_id as id from shares where paid_finance_id is not null").all().map((r) => r.id)
  )
  let count = 0
  for (const person of people) {
    const keys = [person.real_name, person.note].filter((k): k is string => Boolean(k && k.trim().length >= 2)).map((k) => k.trim())
    if (!keys.length) continue
    const incoming = all
      .filter((r) => r.amount > 0 && !used.has(r.id) && keys.some((k) => `${r.description} ${r.note ?? ""}`.includes(k)))
      .sort((a, b) => a.date.localeCompare(b.date))
    for (const r of incoming) {
      const open = db
        .query<{ order_id: string; amount: number; date: string | null }, [string, string]>(
          `select s.order_id, s.amount, coalesce(o.charged_at, o.placed_at) as date from shares s join orders o on o.id = s.order_id
           where s.uber_name = ? and s.paid_at is null and substr(coalesce(o.charged_at, o.placed_at), 1, 10) <= ? order by date`
        )
        .all(person.uber_name, r.date)
      let sum = 0
      const take: string[] = []
      for (const s of open) {
        sum += s.amount
        take.push(s.order_id)
        if (sum >= r.amount) break
      }
      if (sum !== r.amount || !take.length) continue
      const mark = db.query("update shares set paid_at = ?, paid_finance_id = ? where order_id = ? and uber_name = ?")
      for (const id of take) mark.run(r.date, r.id, id, person.uber_name)
      used.add(r.id)
      count += take.length
    }
  }
  return count
}
