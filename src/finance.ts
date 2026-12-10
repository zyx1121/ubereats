// finance.zyx.tw, through its API with the machine token. Reads transactions; writes only a row's note.
import { execFileSync } from "node:child_process"

export type Row = {
  id: number
  account_id: string
  date: string
  /** Cents once rows() returns it (the API itself gives dollars). */
  amount: number
  description: string
  merchant: string | null
  kind: string
  category: string | null
  provisional: boolean | number
  note: string | null
}

const BASE = (process.env.FINANCE_URL ?? "https://finance.zyx.tw").replace(/\/$/, "")

let token: string | undefined
function auth(): string {
  token ??= process.env.FINANCE_TOKEN ?? execFileSync("kilo-secrets", ["get", "finance-token"]).toString().trim()
  return `Bearer ${token}`
}

async function call(path: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { authorization: auth(), "content-type": "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`finance ${init.method ?? "GET"} ${path.split("?")[0]}: HTTP ${res.status}`)
  return res.json()
}

/** Every month from start (YYYY-MM-DD) to today, as YYYY-MM. */
export function months(start: string, today = new Date()): string[] {
  const out: string[] = []
  let y = Number(start.slice(0, 4))
  let m = Number(start.slice(5, 7))
  const endY = today.getUTCFullYear()
  const endM = today.getUTCMonth() + 1
  while (y < endY || (y === endY && m <= endM)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`)
    m++
    if (m > 12) {
      m = 1
      y++
    }
  }
  return out
}

/** All rows in the months since start. */
export async function rows(start: string): Promise<Row[]> {
  const all: Row[] = []
  for (const month of months(start)) {
    const got = (await call(`/api/v1/transactions?month=${month}&limit=2000`)) as Row[]
    all.push(...got)
  }
  // The API gives plain dollars; the store keeps cents.
  return all.filter((r) => r.date >= start).map((r) => ({ ...r, amount: Math.round(r.amount * 100) }))
}

/** Sets only the note: kind and category are left alone (they would spread to the merchant's other rows). */
export async function setNote(id: number, note: string): Promise<void> {
  await call(`/api/v1/transactions/${id}`, { method: "PATCH", body: JSON.stringify({ note }) })
}
