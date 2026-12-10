// Pure matching of Uber orders to card charges in finance.

export type Order = { id: string; kind: string; store: string; day: string; total: number; card: string | null }
export type Charge = { id: number; account: string; date: string; amount: number; description: string; provisional: boolean }
export type Pair = { order: string; charge: number; cost: number }

/** Days a charge may post after the order (statements post a day or more late). */
export const LAG = 4
const NO = 1e9

/** "優步－Ｔｅｓｔ小A1111 TAIPEI" → "test小": the store text a charge carries, NFKC, no spaces, no card trailer. */
export function chargeStore(description: string): string {
  return description
    .normalize("NFKC")
    .replace(/^\s*(優步|uber\s*eats|uber)\s*[-－—:]?\s*/i, "")
    .replace(/A?\d{4}\s+(TAIPEI|Taipei|TW)\s*$/i, "")
    .replace(/\s+/g, "")
    .toLowerCase()
}

const squash = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").toLowerCase()

/** How much a charge's text says about the order: 0 names it, 1 is generic, NO contradicts it. */
export function storeCost(o: Order, c: Charge): number {
  const d = c.description.normalize("NFKC")
  if (o.kind === "membership") return /優食/.test(d) ? 0 : NO
  if (/優食/.test(d)) return NO // Uber One's own charges
  const text = chargeStore(d)
  if (o.kind === "ride") return /車隊|計程|taxi|uber$/i.test(text) || squash(o.store).startsWith(text.slice(0, 4)) ? 0 : /優步|uber/i.test(d) ? 1 : NO
  if (!/優步|uber/i.test(d)) return 1 // a notice that names no merchant ("國泰刷卡 餐飲")
  if (/車隊|計程/.test(text)) return NO
  const store = squash(o.store)
  if (text && (store.startsWith(text) || text.startsWith(store))) return 0
  // A truncated or re-worded name: at least the first 2 characters agree.
  let common = 0
  while (common < Math.min(text.length, store.length) && text[common] === store[common]) common++
  return common >= 2 ? 0.5 : NO
}

const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000)

export function cost(o: Order, c: Charge, cards: Map<string, string>): number {
  if (c.amount !== -o.total) return NO
  const lag = dayDiff(o.day, c.date)
  if (lag < -1 || lag > LAG) return NO
  const s = storeCost(o, c)
  if (s >= NO) return NO
  const account = o.card ? cards.get(o.card) : undefined
  if (account && account !== c.account) return NO
  return s * 10 + Math.abs(lag)
}

/** Minimum-cost assignment (Hungarian, rows = orders), pairs with an impossible cost dropped. */
export function assign(orders: Order[], charges: Charge[], cards = new Map<string, string>()): Pair[] {
  const n = orders.length
  const m = charges.length
  if (!n || !m) return []
  const size = Math.max(n, m)
  const a: number[][] = Array.from({ length: size }, (_, i) =>
    Array.from({ length: size }, (_, j) => (i < n && j < m ? Math.min(cost(orders[i], charges[j], cards), NO) : NO))
  )
  // Classic O(n^3) potentials method, 1-indexed.
  const u = new Array(size + 1).fill(0)
  const v = new Array(size + 1).fill(0)
  const p = new Array(size + 1).fill(0)
  const way = new Array(size + 1).fill(0)
  for (let i = 1; i <= size; i++) {
    p[0] = i
    let j0 = 0
    const minv = new Array(size + 1).fill(Infinity)
    const used = new Array(size + 1).fill(false)
    do {
      used[j0] = true
      const i0 = p[j0]
      let delta = Infinity
      let j1 = 0
      for (let j = 1; j <= size; j++) {
        if (used[j]) continue
        const cur = a[i0 - 1][j - 1] - u[i0] - v[j]
        if (cur < minv[j]) {
          minv[j] = cur
          way[j] = j0
        }
        if (minv[j] < delta) {
          delta = minv[j]
          j1 = j
        }
      }
      for (let j = 0; j <= size; j++) {
        if (used[j]) {
          u[p[j]] += delta
          v[j] -= delta
        } else minv[j] -= delta
      }
      j0 = j1
    } while (p[j0] !== 0)
    do {
      const j1 = way[j0]
      p[j0] = p[j1]
      j0 = j1
    } while (j0)
  }
  const out: Pair[] = []
  for (let j = 1; j <= size; j++) {
    const i = p[j] - 1
    if (i < n && j - 1 < m && a[i][j - 1] < NO) out.push({ order: orders[i].id, charge: charges[j - 1].id, cost: a[i][j - 1] })
  }
  return out
}

/** Learns card → account from pairs whose charge text names the order: 2 passes make the second one stricter. */
export function learnCards(orders: Order[], charges: Charge[], pairs: Pair[]): Map<string, string> {
  const votes = new Map<string, Map<string, number>>()
  const byId = new Map(orders.map((o) => [o.id, o]))
  const ch = new Map(charges.map((c) => [c.id, c]))
  for (const p of pairs) {
    const o = byId.get(p.order)
    const c = ch.get(p.charge)
    if (!o?.card || !c || p.cost >= 10) continue
    const v = votes.get(o.card) ?? new Map<string, number>()
    v.set(c.account, (v.get(c.account) ?? 0) + 1)
    votes.set(o.card, v)
  }
  const cards = new Map<string, string>()
  for (const [card, v] of votes) {
    const [best] = [...v.entries()].sort((x, y) => y[1] - x[1])
    if (best && best[1] >= 2) cards.set(card, best[0])
  }
  return cards
}

/** The note this tool writes on a matched charge. */
export function noteFor(o: { kind: string; store: string; items: string | null; group_order: number }): string {
  if (o.kind === "membership") return "Uber One membership"
  if (o.kind === "ride") return `Uber ride: ${o.store}`
  let what = ""
  try {
    const people = JSON.parse(o.items ?? "[]") as { name: string; items: { title: string; qty: number }[] }[]
    const mine = people.find((p) => /\((您本人|您|You)\)/.test(p.name)) ?? (people.length === 1 ? people[0] : undefined)
    if (o.group_order) what = `group order, ${people.length} people`
    else if (mine) what = mine.items.map((it) => (it.qty > 1 ? `${it.title} x${it.qty}` : it.title)).join(", ")
  } catch {}
  const note = `Uber Eats: ${o.store}${what ? ` (${what})` : ""}`
  return note.length > 480 ? note.slice(0, 479) + "…" : note
}
