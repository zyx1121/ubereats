// Uber mail from the local satchel archive into the store. It never talks to a mail
// server or to Uber: satchel's archive is the only source.
import type { Database } from "./db"
import { execFileSync } from "node:child_process"
import { verifyOutlookCopy } from "./gate"
import { parse, readMail } from "./parse"
import { save } from "./save"
import { now, START } from "./store"

export { save, START }

const SATCHEL = process.env.SATCHEL_BIN ?? "satchel"
// SATCHEL_PEEK: reading receipts here must not mark them read in the person's mailboxes.
const satchel = (...argv: string[]) =>
  execFileSync(SATCHEL, argv, { maxBuffer: 256 * 1024 * 1024, env: { ...process.env, SATCHEL_PEEK: "1" } })

type Found = { id: string; date: string; from_addr: string; subject: string }
type Copy = { account: string; sha: string; gone_at: string | null }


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
