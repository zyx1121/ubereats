// One parsed Uber mail into the store. Shared by the hosted collector (collect.ts, the
// satchel archive) and the npm package (local.ts, the person's own mailbox).
import type { Database } from "./db"
import type { Parsed } from "./parse"
import { now } from "./store"

/** Writes one parsed mail; returns what it was. */
export function save(db: Database, p: Parsed, messageId: string, verified: boolean): Parsed["kind"] {
  if (p.kind === "skip") return "skip"
  if (p.kind === "invoice") {
    attachInvoice(db, p)
    return "invoice"
  }
  const pay = p.payments.find((x) => x.amount > 0) ?? p.payments[0]
  const row = {
    kind: p.kind,
    store: p.kind === "membership" ? "Uber One" : p.store,
    placed_at: p.kind === "membership" ? null : p.placedAt,
    charged_at: p.chargedAt,
    total: p.total,
    savings: p.kind === "membership" ? 0 : p.savings,
    card: pay?.last4 ?? null,
    method: pay?.method ?? null,
    message_id: messageId,
    verified: verified ? 1 : 0,
  }
  if (p.kind === "eats") {
    // An order the Uber order list already named keeps its uuid; the mail only adds what it knows.
    // The list may have named it before this mail came: then the row has no xid yet, and the
    // mail joins it by store, amount and time, as merge() joins a mail order to the list.
    const at = p.chargedAt ?? p.placedAt
    const known =
      db.query<{ id: string }, [string]>("select id from orders where xid = ?").get(p.key) ??
      (at
        ? db
            .query<{ id: string; store: string; charged_at: string | null }, [number]>(
              "select id, store, charged_at from orders where kind = 'eats' and xid is null and id not like 'mail:%' and cancelled = 0 and total = ? order by charged_at"
            )
            .all(p.total)
            .filter((r) => sameStore(r.store, p.store) && r.charged_at !== null && minutesApart(r.charged_at, at) < JOIN_MINUTES)
            .sort((x, y) => minutesApart(x.charged_at!, at) - minutesApart(y.charged_at!, at))
            // Two rows equally close: the mail cannot tell which order it is, so it stays a row of its own.
            .find((r, i, all) => i === 0 && (all.length === 1 || minutesApart(all[1].charged_at!, at) !== minutesApart(r.charged_at!, at)))
        : null)
    db.query(
      `insert into orders (id, kind, store, placed_at, charged_at, total, savings, card, method, xid, message_id, verified, updated_at)
       values ($id, $kind, $store, $placed_at, $charged_at, $total, $savings, $card, $method, $xid, $message_id, $verified, $at)
       on conflict(id) do update set store = excluded.store, placed_at = excluded.placed_at, charged_at = excluded.charged_at,
         total = excluded.total, savings = excluded.savings, card = excluded.card, method = excluded.method,
         xid = excluded.xid, message_id = excluded.message_id, verified = max(orders.verified, excluded.verified), updated_at = excluded.updated_at`
    ).run(withDollar({ ...row, id: known?.id ?? `mail:${p.key}`, xid: p.key, at: now() }))
    return "eats"
  }
  db.query(
    `insert into orders (id, kind, store, placed_at, charged_at, total, savings, card, method, message_id, verified, fees, updated_at)
     values ($id, $kind, $store, $placed_at, $charged_at, $total, $savings, $card, $method, $message_id, $verified, $fees, $at)
     on conflict(id) do update set total = excluded.total, charged_at = excluded.charged_at, card = excluded.card,
       verified = max(orders.verified, excluded.verified), updated_at = excluded.updated_at`
  ).run(withDollar({ ...row, id: `${p.kind}:${p.key}`, fees: p.kind === "ride" && p.detail ? JSON.stringify([{ label: p.detail, amount: 0 }]) : null, at: now() }))
  return p.kind
}

/** An e-invoice carries Uber's own fees for one Eats order: attach it to the order charged at the same minute. */
function attachInvoice(db: Database, inv: Extract<Parsed, { kind: "invoice" }>) {
  if (!inv.issuedAt) return
  const minute = inv.issuedAt.slice(0, 16)
  const order = db
    .query<{ id: string; fees: string | null }, [string]>(
      "select id, fees from orders where kind = 'eats' and substr(charged_at, 1, 16) = ? order by updated_at desc limit 1"
    )
    .get(minute)
  if (!order) return
  db.query("update orders set invoice = ?, fees = coalesce(fees, ?), updated_at = ? where id = ?").run(
    inv.number,
    JSON.stringify(inv.lines.map((l) => ({ label: l.name, amount: l.amount }))),
    now(),
    order.id
  )
}

/** The same store: one name starts with the other once spaces go ("測試早餐" and "測試早餐 (一號店)"). */
export const sameStore = (a: string, b: string) => {
  const x = a.normalize("NFKC").replace(/\s+/g, "")
  const y = b.normalize("NFKC").replace(/\s+/g, "")
  return x.length >= 2 && y.length >= 2 && (x.startsWith(y) || y.startsWith(x))
}
export const minutesApart = (a: string, b: string) => Math.abs(new Date(a).getTime() - new Date(b).getTime()) / 60_000
/** How far apart a receipt's time and the order list's completion time may be for one order. */
export const JOIN_MINUTES = 180

const withDollar = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [`$${k}`, v ?? null])) as Record<string, string | number | null>
