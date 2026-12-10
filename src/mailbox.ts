// The person's own mail, for the npm package: a folder of .eml files, an mbox file, or an
// IMAP mailbox. Read only: IMAP opens the mailbox with EXAMINE and fetches with BODY.PEEK,
// so no flag changes, and nothing is ever sent, moved or deleted.
import { createReadStream, readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"

/** The addresses Uber sends receipts and e-invoices from. */
export const SENDERS = ["noreply@uber.com", "uberone@uber.com", "noreply@uberegui.com"]

export type Raw = { where: string; raw: Uint8Array }

export type Source =
  | { kind: "dir"; path: string }
  | { kind: "mbox"; path: string }
  | { kind: "imap"; host: string; port: number; user: string; password: string; mailbox: string }

/**
 * UBEREATS_MAIL: a folder (.eml files, read recursively), a file (mbox), or
 * imaps://user@host[:port][/mailbox] with the password in UBEREATS_IMAP_PASSWORD.
 */
export function sourceOf(mail: string | undefined, password: string | undefined): Source | null {
  if (!mail) return null
  if (/^imaps?:\/\//i.test(mail)) {
    const u = new URL(mail)
    if (u.protocol !== "imaps:") throw new Error("Only imaps:// (IMAP over TLS, port 993) is supported.")
    if (!u.username) throw new Error("Put the user in the URL: imaps://you%40example.com@imap.example.com")
    if (!password) throw new Error("Set UBEREATS_IMAP_PASSWORD, or run `npx -y @zyx1121/ubereats init`.")
    return {
      kind: "imap",
      host: u.hostname,
      port: u.port ? Number(u.port) : 993,
      user: decodeURIComponent(u.username),
      password,
      mailbox: decodeURIComponent(u.pathname.replace(/^\//, "")) || "INBOX",
    }
  }
  const st = statSync(mail, { throwIfNoEntry: false })
  if (!st) throw new Error(`${mail} does not exist. Point UBEREATS_MAIL at a folder of .eml files, an mbox file or an imaps:// URL.`)
  return st.isDirectory() ? { kind: "dir", path: mail } : { kind: "mbox", path: mail }
}

/** Every .eml file under a folder. */
export async function* fromDir(dir: string): AsyncGenerator<Raw> {
  for (const name of readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()) {
    if (!name.toLowerCase().endsWith(".eml")) continue
    const path = join(dir, name)
    if (statSync(path).isFile()) yield { where: path, raw: readFileSync(path) }
  }
}

/**
 * Every message in an mbox file, read line by line so a large export (Google Takeout)
 * never sits in memory whole. A message starts at a "From " line; ">From " lines are unquoted (mboxrd).
 */
export async function* fromMbox(path: string): AsyncGenerator<Raw> {
  const lines = createInterface({ input: createReadStream(path, { encoding: "latin1" }), crlfDelay: Infinity })
  let cur: string[] | null = null
  let n = 0
  const flush = (): Raw | null => (cur && cur.length ? { where: `${path}#${n}`, raw: Buffer.from(cur.join("\r\n"), "latin1") } : null)
  for await (const line of lines) {
    if (line.startsWith("From ")) {
      const done = flush()
      if (done) yield done
      cur = []
      n++
      continue
    }
    if (cur) cur.push(/^>+From /.test(line) ? line.slice(1) : line)
  }
  const done = flush()
  if (done) yield done
}

/** Uber's mail in one IMAP mailbox since a date, opened read only. */
export async function* fromImap(s: Extract<Source, { kind: "imap" }>, since: Date | null): AsyncGenerator<Raw> {
  const { ImapFlow } = await import("imapflow")
  const client = new ImapFlow({ host: s.host, port: s.port, secure: true, auth: { user: s.user, pass: s.password }, logger: false })
  try {
    await client.connect()
  } catch (e) {
    const err = e as { authenticationFailed?: boolean; message: string }
    throw new Error(
      err.authenticationFailed
        ? `IMAP sign-in to ${s.host} failed: check the user and use an app password (run init again).`
        : `IMAP connection to ${s.host}:${s.port} failed: ${err.message}`
    )
  }
  try {
    await client.mailboxOpen(s.mailbox, { readOnly: true })
    const uids = new Set<number>()
    // FROM is a substring search by the standard, but some servers match whole addresses
    // only: ask for Uber's known senders and for its domains, and keep each message once.
    for (const from of [...SENDERS, "uber.com", "uberegui.com"]) {
      const found = await client.search({ from, ...(since ? { since } : {}) }, { uid: true })
      for (const uid of found || []) uids.add(uid)
    }
    if (!uids.size) return
    for await (const m of client.fetch([...uids].sort((a, b) => a - b).join(","), { source: true }, { uid: true })) {
      if (m.source) yield { where: `${s.mailbox}#${m.uid}`, raw: m.source }
    }
  } finally {
    await client.logout().catch(() => {})
  }
}

/** One name per source, so a sync narrows its search only when it reads the same place again. */
export function sourceKey(s: Source): string {
  return s.kind === "imap" ? `imap:${s.user}@${s.host}:${s.port}/${s.mailbox}` : `${s.kind}:${s.path}`
}

/** Size and modification time of a file source; a sync skips a source whose stamp has not changed. */
export function stamp(s: Source): string | null {
  if (s.kind === "mbox") {
    const st = statSync(s.path)
    return `${st.size}:${st.mtimeMs}`
  }
  if (s.kind === "dir") {
    let n = 0
    let size = 0
    let latest = 0
    for (const name of readdirSync(s.path, { recursive: true, encoding: "utf8" })) {
      if (!name.toLowerCase().endsWith(".eml")) continue
      const st = statSync(join(s.path, name))
      n++
      size += st.size
      latest = Math.max(latest, st.mtimeMs)
    }
    return `${n}:${size}:${latest}`
  }
  return null
}

/** Whether the raw header's From names an Uber domain: a cheap check before the full MIME parse. */
export function fromUber(raw: Uint8Array): boolean {
  const head = Buffer.from(raw.subarray(0, 65536)).toString("latin1")
  const end = head.search(/\r?\n\r?\n/)
  const header = (end < 0 ? head : head.slice(0, end)).replace(/\r?\n[ \t]+/g, " ")
  const from = /^from:(.*)$/im.exec(header)
  return !!from && /[@.](uber\.com|uberegui\.com)\b/i.test(from[1])
}

export function read(s: Source, since: Date | null): AsyncGenerator<Raw> {
  if (s.kind === "dir") return fromDir(s.path)
  if (s.kind === "mbox") return fromMbox(s.path)
  return fromImap(s, since)
}
