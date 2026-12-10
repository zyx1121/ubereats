// Whether a copy from the Outlook mailbox really came from Uber. Adapted from
// zyx-tw/finance ingest/mail.ts (305d77e, MIT), where the reasoning and the
// measurements behind every check are written down. Only the sender list differs.

/** The senders whose mail may become orders. A From domain must be one of these or below one. */
export const UBER_DOMAINS = ["uber.com", "uberegui.com"]

export const isUber = (domain: string) =>
  UBER_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))

export function headers(raw: string): { name: string; value: string }[] | null {
  const end = raw.search(/\r?\n\r?\n/)
  const block = (end < 0 ? raw : raw.slice(0, end)).replace(/\r?\n[ \t]+/g, " ")
  const out: { name: string; value: string }[] = []
  for (const line of block.split(/\r?\n/)) {
    const m = /^([!-9;-~]+):[ \t]*([^\r\n\u2028\u2029]*)$/.exec(line)
    if (!m) return null
    out.push({ name: m[1].toLowerCase(), value: m[2].trim() })
  }
  return out
}

/**
 * RFC 8601 comments "(...)", nested ones too, and quoted strings out, so text
 * inside them cannot pose as a result. A parenthesis or quote left over means
 * the value does not parse: null.
 */
export function bare(value: string): string | null {
  let out = value.replace(/"(?:[^"\\]|\\.)*"/g, '""')
  for (let before = ""; before !== out;) {
    before = out
    out = out.replace(/\((?:[^()\\]|\\.)*\)/g, " ")
  }
  return /[()"]/.test(out.replace(/""/g, "")) ? null : out
}

/**
 * The domain of the one mailbox in a From header, or null when there is not
 * exactly one. The address in angle brackets counts, not the display name; a
 * quoted local part cannot lend its "@domain" to the result.
 */
export function fromDomain(from: string | undefined): string | null {
  if (!from) return null
  const plain = bare(from)
  // A comma outside quotes separates mailboxes: more than one is not a sender.
  if (plain === null || plain.includes(",")) return null
  const angled = plain.match(/<[^<>]*>/g) ?? []
  if (angled.length > 1) return null
  const spec = angled.length ? angled[0]!.slice(1, -1) : plain
  const m = /^\s*[^\s@<>"(),;:]+@([a-z0-9.-]+)\s*$/i.exec(spec)
  return m ? m[1].replace(/\.$/, "").toLowerCase() : null
}

export type Verdict =
  { ok: true; domain: string } | { ok: false; reason: string }

/** Bump when verifyOutlookCopy changes, so the runner reads its earlier refusals again. */
export const GATE_VERSION = 2

/**
 * The host of the hop where the mail entered Microsoft from the internet: the
 * first Received whose "by" host is <host>.mail.protection.outlook.com, the
 * whole token, so "…outlook.com.evil.test" is someone else. Null when no hop is.
 */
function ingress(all: { name: string; value: string }[]) {
  for (let i = 0; i < all.length; i++) {
    if (all[i].name !== "received") continue
    const value = bare(all[i].value)
    const by = value && /(?:^|\s)by\s+(\S+)/i.exec(value)?.[1].toLowerCase()
    const host = by && /^([a-z0-9-]+)\.mail\.protection\.outlook\.com$/.exec(by)?.[1]
    if (host) return { at: i, host }
  }
  return null
}

/** Headers Microsoft writes above the internet hop on every copy measured; nothing else may sit there. */
const ABOVE_INGRESS = new Set([
  "received",
  "received-spf",
  "authentication-results",
  "arc-authentication-results",
  "arc-message-signature",
  "arc-seal",
])

/**
 * Whether a copy fetched from the Outlook mailbox really came from Uber.
 *
 * Only copies from the Outlook account's own fetch reach this (mail-cli.ts),
 * so Microsoft is the receiver, and the question is which result Microsoft
 * wrote. Headers are prepended as mail travels, so whatever the sender wrote
 * sits below the hop where the mail entered Microsoft (a Received "by
 * <host>.mail.protection.outlook.com"). Measured on 271 Outlook copies from
 * 2026-11 to 2026-12-10:
 *
 * - Every copy with that hop has exactly one Authentication-Results, above it.
 * - A result the sender brought is renamed Authentication-Results-Original and
 *   sits below the hop (3 copies).
 * - Above the hop there are only Received, Received-SPF, Authentication-Results
 *   and ARC-* headers.
 * - X-MS-Exchange-Organization-AuthSource names the same host as the hop, and
 *   X-MS-Exchange-Organization-AuthAs is Anonymous, once each.
 * - The result starts with the id "mx.microsoft.com 1;" (262) or with no id at
 *   all, straight at "spf=" (9, all from 2026-12-03 on). RFC 8601 asks for the
 *   id; Microsoft's own documentation shows results without it.
 *
 * So the gate wants: the hop, exactly one Authentication-Results in the whole
 * header block and above the hop, only the headers listed above the hop, one
 * AuthSource naming the hop's host, one AuthAs of Anonymous, one compauth=, and
 * either Microsoft's id or none. A sender who forges a result lands below the
 * hop, which makes two results: refused. The id alone proves nothing, as a
 * forger can write it too; the position does the work. The X-MS fields and
 * compauth= are checked because every copy has them, not because a sender is
 * known to be unable to write them (that is inferred from Exchange's header
 * firewall, not measured): the exactly-once counts are what refuse a copy
 * where Microsoft left a forged one in place.
 *
 * The DMARC result in it must pass for the very domain in From, and that
 * domain must be Uber's. A copy from any other mailbox is not trusted here.
 */
export function verifyOutlookCopy(raw: string): Verdict {
  const all = headers(raw)
  if (!all) return { ok: false, reason: "malformed" }
  const froms = all.filter((h) => h.name === "from")
  if (froms.length !== 1) return { ok: false, reason: "from" }
  const domain = fromDomain(froms[0].value)
  if (!domain) return { ok: false, reason: "from" }
  if (!isUber(domain)) return { ok: false, reason: "not-uber" }
  const hop = ingress(all)
  if (!hop) return { ok: false, reason: "no-ingress" }
  if (all.slice(0, hop.at).some((h) => !ABOVE_INGRESS.has(h.name)))
    return { ok: false, reason: "above-ingress" }
  const results = all
    .map((h, i) => ({ ...h, i }))
    .filter((h) => h.name === "authentication-results")
  if (results.length !== 1 || results[0].i > hop.at)
    return { ok: false, reason: "no-receiver-result" }
  const one = (name: string) => {
    const found = all.filter((h) => h.name === name)
    return found.length === 1 ? found[0].value.trim().toLowerCase() : null
  }
  const source = one("x-ms-exchange-organization-authsource")
  if (source?.split(".")[0] !== hop.host || one("x-ms-exchange-organization-authas") !== "anonymous")
    return { ok: false, reason: "not-from-internet" }
  const value = bare(results[0].value)
  if (value === null) return { ok: false, reason: "malformed" }
  const top = { value }
  // The receiver's id is the header's first word, exactly, or absent: "mx.microsoft.com.other.test" is someone else.
  if (!/^\s*(?:mx\.microsoft\.com(?:\s+\d+)?\s*;|spf=)/i.test(top.value))
    return { ok: false, reason: "no-receiver-result" }
  if ((top.value.match(/\bcompauth=/gi) ?? []).length !== 1)
    return { ok: false, reason: "compauth" }
  // One result per header: a second dmarc= means the header is not one receiver's own.
  if ((top.value.match(/\bdmarc=/gi) ?? []).length !== 1)
    return { ok: false, reason: "dmarc" }
  const dmarc = /(?:^|;)\s*dmarc=(\w+)[^;]*?header\.from=([^\s;]+)/i.exec(
    top.value
  )
  if (!dmarc) return { ok: false, reason: "dmarc" }
  if (dmarc[2].toLowerCase() !== domain)
    return { ok: false, reason: "dmarc-domain" }
  const result = dmarc[1].toLowerCase()
  if (result === "bestguesspass") {
    // The sender publishes no DMARC policy, so Microsoft guessed. Then a valid DKIM signature
    // of the From domain itself, or of Uber domain it sits under, must vouch for the mail.
    const signer = /(?:^|;)\s*dkim=pass\b[^;]*?header\.d=([^\s;]+)/i
      .exec(top.value)?.[1]
      .toLowerCase()
    if (
      !signer ||
      !isUber(signer) ||
      !(domain === signer || domain.endsWith(`.${signer}`))
    )
      return { ok: false, reason: "dkim" }
  } else if (result !== "pass") return { ok: false, reason: "dmarc" }
  return { ok: true, domain }
}

