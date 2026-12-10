// Uber mail, as satchel archived it, turned into what the store keeps.
// Pure functions only: reading the archive and writing the store is collect.ts.
import PostalMime from "postal-mime"

/** Amounts are integer cents, like finance. */
export type Payment = { method: string; last4: string; amount: number }

export type Parsed =
  | {
      kind: "eats" | "ride"
      /** The order's id: the receipt's xid for Eats, the mail's X-Uber-Id for a ride. */
      key: string
      store: string
      placedAt: string | null
      chargedAt: string | null
      total: number
      savings: number
      payments: Payment[]
      /** A ride's fleet. */
      detail?: string
    }
  | { kind: "membership"; key: string; chargedAt: string | null; total: number; payments: Payment[]; until: string | null }
  | {
      kind: "invoice"
      number: string
      issuedAt: string | null
      total: number
      /** Uber's own lines on the invoice: delivery fee, service fee and their discounts. */
      lines: { name: string; amount: number }[]
    }
  | { kind: "skip"; why: string }

/** Every non-empty text line of the mail's HTML (or plain) body, in order, NFKC so full-width text compares. */
export function lines(html: string): string[] {
  const text = html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;|&#160;/gi, " ")
    .replace(/&bull;/gi, "•")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  return text
    .split("\n")
    .map((l) => l.normalize("NFKC").replace(/\s+/g, " ").trim())
    .filter(Boolean)
}

/** "$1,234.00", "-$12.00", "NT$100" or "100" → cents; null when the line is not one amount. */
export function money(line: string): number | null {
  const m = /^(-)?\s*(?:NT)?\$?\s*(-)?([\d,]+)(?:\.(\d{1,2}))?$/.exec(line.trim())
  if (!m) return null
  const cents = Number(m[3].replace(/,/g, "")) * 100 + Number((m[4] ?? "0").padEnd(2, "0"))
  return m[1] || m[2] ? -cents : cents
}

const pad = (n: number) => String(n).padStart(2, "0")

/** 上午, 早上, 凌晨 are before noon; 下午, 晚上, 中午 after it (12 stays 12). */
function hour24(part: string, h: number): number {
  const pm = /下午|晚上|中午|傍晚/.test(part)
  if (pm) return h === 12 ? 12 : h + 12
  return h === 12 ? 0 : h
}

/** A Taipei wall-clock time as ISO with +08:00, from "2026 年 1 月 2 日 , 下午 3:04" or "2026/1/2 下午 3:04". */
export function taipei(text: string): string | null {
  const m =
    /(\d{4})\s*(?:年|\/)\s*(\d{1,2})\s*(?:月|\/)\s*(\d{1,2})\s*日?\s*[,，在]?\s*(上午|下午|早上|晚上|中午|凌晨|傍晚)\s*(\d{1,2}):(\d{2})/.exec(
      text
    )
  if (!m) return null
  const h = hour24(m[4], Number(m[5]))
  return `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}T${pad(h)}:${m[6]}:00+08:00`
}

/** The payment lines: "Apple Pay Mastercard ••••1111" followed by its amount. */
export function payments(ls: string[]): Payment[] {
  const out: Payment[] = []
  for (let i = 0; i < ls.length; i++) {
    const m = /^(.*?)\s*(?:•|·|\*){2,4}\s*(\d{4})$/.exec(ls[i])
    if (!m) continue
    const amount = money(ls[i + 1] ?? "")
    if (amount === null) continue
    out.push({ method: m[1].trim(), last4: m[2], amount })
  }
  return out
}

/** The amount on the line after the first line equal to label. */
function after(ls: string[], label: string): number | null {
  const i = ls.indexOf(label)
  return i < 0 ? null : money(ls[i + 1] ?? "")
}

export type Mail = { subject: string; from: string; html: string; headers: Record<string, string> }

export async function readMail(raw: string | Uint8Array): Promise<Mail> {
  const m = await PostalMime.parse(raw)
  const headers: Record<string, string> = {}
  for (const h of m.headers) if (!(h.key in headers)) headers[h.key] = h.value
  return {
    subject: (m.subject ?? "").normalize("NFKC"),
    from: (m.from?.address ?? "").toLowerCase(),
    html: m.html ?? (m.text ?? "").replace(/\n/g, "<br>"),
    headers,
  }
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/

export function parse(mail: Mail): Parsed {
  const ls = lines(mail.html)
  const { subject, from } = mail
  if (from.endsWith("uberegui.com")) {
    const number = /([A-Z]{2})-?(\d{8})/.exec(subject)
    const total = money(ls.find((l) => l.startsWith("總計 "))?.slice(3) ?? "")
    if (!number || total === null) return { kind: "skip", why: "invoice-unreadable" }
    const issued = ls.find((l) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(l))
    const start = ls.indexOf("小計")
    const stop = ls.findIndex((l, i) => i > start && l.startsWith("補充說明"))
    const items: { name: string; amount: number }[] = []
    if (start >= 0)
      for (let i = start + 1; i + 2 < (stop < 0 ? ls.length : stop); i += 3) {
        const amount = money(ls[i + 2].replace("$-", "-$"))
        if (amount === null || !/\*\s*\d+$/.test(ls[i + 1])) break
        items.push({ name: ls[i], amount })
      }
    return {
      kind: "invoice",
      number: number[1] + number[2],
      issuedAt: issued ? `${issued.replace(" ", "T")}+08:00` : null,
      total: total,
      lines: items,
    }
  }
  if (from === "uberone@uber.com" && subject.includes("付款確認")) {
    const pays = payments(ls)
    const total = after(ls, "總費用 (含加值型營業稅)") ?? pays[0]?.amount
    if (total == null) return { kind: "skip", why: "membership-unreadable" }
    const until = ls[ls.indexOf("有效期限:") + 1] ?? ""
    return {
      kind: "membership",
      key: (mail.headers["message-id"] ?? "").replace(/[<>]/g, ""),
      chargedAt: taipei(mail.headers["date"] ? taipeiOf(mail.headers["date"]) : ""),
      total,
      payments: pays,
      until: taipei(until),
    }
  }
  if (from !== "noreply@uber.com") return { kind: "skip", why: "sender" }
  const eats = /Uber Eats/.test(subject) && /訂單/.test(subject) && !/團購/.test(subject)
  const ride = /搭乘的行程/.test(subject)
  if (!eats && !ride) return { kind: "skip", why: "not-a-receipt" }
  const total = after(ls, "總計")
  if (total === null) return { kind: "skip", why: "no-total" }
  const pays = payments(ls)
  const charged = pays.length ? ls.slice(ls.findIndex((l) => /(•|·){2,4}\s*\d{4}$/.test(l))).map(taipei).find(Boolean) ?? null : null
  if (eats) {
    const store = ls.map((l) => /^以下是您在(.+?)訂購的電子明細/.exec(l)?.[1]).find(Boolean)
    const xid = ls.map((l) => (l.startsWith("xid") ? UUID.exec(l)?.[0] : undefined)).find(Boolean)
    if (!store || !xid) return { kind: "skip", why: "eats-unreadable" }
    const savingsAt = ls.findIndex((l) => l.startsWith("已使用 Uber One 優惠"))
    return {
      kind: "eats",
      key: xid,
      store: store.trim(),
      placedAt: taipei(ls.slice(0, 3).join(" ")),
      chargedAt: charged,
      total,
      savings: savingsAt > 0 ? money(ls[savingsAt - 1]) ?? 0 : 0,
      payments: pays,
    }
  }
  const fleetAt = ls.indexOf("車行/車隊:")
  const id = mail.headers["x-uber-id"] ?? (mail.headers["message-id"] ?? "").replace(/[<>]/g, "")
  // "我們已在您的付款方式…暫時預扣一筆 $3.00 的款項。此預扣不會實際扣款": a hold, not a charge.
  const held = ls.some((l) => /暫時預扣/.test(l) && /不會實際扣款/.test(l))
  const discounts = ls.flatMap((l, i) => (l === "折扣優惠" || l === "Uber One 點數" ? [money(ls[i + 1] ?? "") ?? 0] : []))
  return {
    kind: "ride",
    key: id,
    store: fleetAt >= 0 ? ls[fleetAt + 1] : "Uber",
    placedAt: null,
    chargedAt: charged,
    total: held ? 0 : total,
    savings: -discounts.reduce((a, b) => a + b, 0),
    payments: pays,
    detail: ls.find((l) => /公里/.test(l)),
  }
}

/** An RFC 2822 Date header as Taipei wall-clock text taipei() reads. */
export function taipeiOf(date: string): string {
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return ""
  const t = new Date(d.getTime() + 8 * 3600_000)
  const h = t.getUTCHours()
  return `${t.getUTCFullYear()}/${t.getUTCMonth() + 1}/${t.getUTCDate()} ${h < 12 ? "上午" : "下午"} ${h % 12 === 0 ? 12 : h % 12}:${pad(t.getUTCMinutes())}`
}
