// Uber mail from the local satchel archive into the store. It never talks to a mail
// server or to Uber: satchel's archive is the only source.
import type { Database } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import { verifyOutlookCopy } from "./gate"
import { parse, readMail, type Parsed } from "./parse"
import { now } from "./store"

const SATCHEL = process.env.SATCHEL_BIN ?? "satchel"
const satchel = (...argv: string[]) => execFileSync(SATCHEL, argv, { maxBuffer: 256 * 1024 * 1024 })

type Found = { id: string; date: string; from_addr: string; subject: string }
type Copy = { account: string; sha: string; gone_at: string | null }

/** Mail before this is not read: the archive starts here. */
export const START = process.env.UBEREATS_START ?? "2026-09-01"

const SENDERS = ["noreply@uber.com", "uberone@uber.com", "noreply@uberegui.com"]

export type Collected = { read: number; orders: number; eats: number; invoices: number; skipped: number; failed: number; unreadable: number }

/** Why a mail that looks like a receipt could not be read: Uber changed a template, or the mail is broken. */
const UNREADABLE = new Set(["eats-unreadable", "no-total", "invoice-unreadable", "membership-unreadable"])
const TRIES = 3

export async function collect(db: Database): Promise<Collected> {
  const count: Collected = { read: 0, orders: 0, eats: 0, invoices: 0, skipped: 0, failed: 0, unreadable: 0 }
  const found = JSON.parse(satchel("find", "--from", "uber", "--since", START, "-n", "100000", "--json").toString()) as (Found & { places?: string })[]
  const seen = db.query<{ status: string; reason: string | null; copies: string | null; tries: number }, [string]>(
    "select status, reason, copies, tries from mails where message_id = ?"
  )
  const mark = db.query("insert or replace into mails (message_id, kind, status, reason, copies, tries, at) values (?, ?, ?, ?, ?, ?, ?)")
  // Oldest first, so a later receipt for the same order wins.
  for (const m of found.sort((a, b) => a.date.localeCompare(b.date))) {
    if (!SENDERS.includes(m.from_addr.toLowerCase())) continue
    // A Message-ID comes from the mail itself: never let one read as an option.
    if (m.id.startsWith("-")) continue
    const places = m.places ?? ""
    const before = seen.get(m.id)
    // Read again: a failure (up to TRIES), and unverified mail once its copies change (Outlook's may arrive late).
    const again =
      before &&
      ((before.status === "failed" && before.tries < TRIES) || (before.status === "done" && before.reason === "unverified" && before.copies !== places))
    if (before && !again) continue
    const tries = before?.status === "failed" ? before.tries + 1 : 1
    count.read++
    try {
      const all = JSON.parse(satchel("where", m.id, "--json").toString()) as Copy[]
      const live = all.filter((c) => !c.gone_at)
      let verified = false
      let raw: string | null = null
      for (const c of all.filter((c) => c.account === "outlook")) {
        const text = satchel("show", c.sha).toString("latin1")
        if (verifyOutlookCopy(text).ok) {
          verified = true
          raw = text
          break
        }
      }
      const first = live[0] ?? all[0]
      if (!raw && first) raw = satchel("show", first.sha).toString("latin1")
      if (!raw) {
        mark.run(m.id, "unknown", "skipped", "no-copy", places, tries, now())
        count.skipped++
        continue
      }
      const parsed = parse(await readMail(Buffer.from(raw, "latin1")))
      // Still unverified: the same text again, nothing to change.
      if (before?.status === "done" && !verified) {
        mark.run(m.id, parsed.kind, "done", "unverified", places, 1, now())
        continue
      }
      if (parsed.kind === "skip" && UNREADABLE.has(parsed.why)) {
        mark.run(m.id, "receipt", "failed", parsed.why, places, tries, now())
        count.failed++
        if (tries === TRIES) count.unreadable++
        continue
      }
      const kind = save(db, parsed, m.id, verified)
      if (kind === "skip") count.skipped++
      else if (kind === "invoice") count.invoices++
      else count.orders++
      if (kind === "eats") count.eats++
      mark.run(m.id, parsed.kind, kind === "skip" ? "skipped" : "done", parsed.kind === "skip" ? parsed.why : verified ? null : "unverified", places, 1, now())
    } catch (e) {
      count.failed++
      if (tries === TRIES) count.unreadable++
      mark.run(m.id, "unknown", "failed", String((e as Error).message).slice(0, 200), places, tries, now())
    }
  }
  return count
}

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
    const known = db.query<{ id: string }, [string]>("select id from orders where xid = ?").get(p.key)
    db.query(
      `insert into orders (id, kind, store, placed_at, charged_at, total, savings, card, method, xid, message_id, verified, updated_at)
       values ($id, $kind, $store, $placed_at, $charged_at, $total, $savings, $card, $method, $xid, $message_id, $verified, $at)
       on conflict(id) do update set store = excluded.store, placed_at = excluded.placed_at, charged_at = excluded.charged_at,
         total = excluded.total, savings = excluded.savings, card = excluded.card, method = excluded.method,
         message_id = excluded.message_id, verified = max(orders.verified, excluded.verified), updated_at = excluded.updated_at`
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

const withDollar = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [`$${k}`, v ?? null])) as Record<string, string | number | null>
