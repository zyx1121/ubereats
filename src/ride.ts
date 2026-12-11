// Ride fares from Uber's web app, for a trip now and at reserve pickup times. Like the
// order list, the read runs on the Mac that holds the Safari session: scripts/ride.py goes
// over ssh on stdin and its JSON comes back on stdout. The session cookie never leaves the
// Mac. Read only: nothing requests, reserves or pays for a ride. Called only when a person asks.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const RIDE = join(import.meta.dir, "..", "scripts", "ride.py")

export type Point = { lat: number; lng: number }
export type Product = {
  name: string
  /** Uber's own text: "$969", "$430-550" for a metered taxi, or a hint when there is no price. */
  fare: string
  low: number | null
  high: number | null
  seats: number | null
  available: boolean
  /** Minutes until a driver arrives; now only. */
  pickup_in_min: number | null
  /** Minutes from now to drop-off, pickup wait included; now only (Uber gives none for a reserve). */
  dropoff_in_min: number | null
}
export type Quote = { at: string; products: Product[]; error?: string }
export type Estimate = { from: Point; to: Point; distance_km: number | null; quotes: Quote[]; note: string }

/** "$1,156" -> [1156, 1156], "$430-550" -> [430, 550], anything else -> [null, null]. */
export function fareRange(text: string): [number | null, number | null] {
  const m = /^\D*([\d,]+)(?:\s*[-–]\s*([\d,]+))?\s*$/.exec(text ?? "")
  if (!m) return [null, null]
  const low = Number(m[1].replaceAll(",", ""))
  return [low, m[2] ? Number(m[2].replaceAll(",", "")) : low]
}

/** Uber's GraphQL reply for one pickup time into products, cheapest first. */
export function toQuote(at: string, body: any): Quote & { distance: number | null } {
  const err = body?.errors?.[0]
  if (err || !body?.data?.products) {
    const ext = err?.extensions ?? {}
    return { at, products: [], error: String(ext.title ?? err?.message ?? "no products") + (ext.subtitle ? `: ${ext.subtitle}` : ""), distance: null }
  }
  let distance: number | null = null
  const products: Product[] = []
  for (const tier of body.data.products.tiers ?? [])
    for (const p of tier.products ?? []) {
      const f = p.fares?.[0] ?? {}
      // A product with no seats carries parcels (Uber Connect), not people.
      if (f.capacity === 0) continue
      try {
        distance ??= JSON.parse(f.meta ?? "{}")?.upfrontFare?.unmodifiedDistance ?? null
      } catch {}
      const [low, high] = fareRange(String(f.fare ?? ""))
      const trip = Number(p.estimatedTripTime) || 0
      products.push({
        name: String(p.displayName ?? p.description ?? "?"),
        fare: String(f.fare ?? ""),
        low,
        high,
        seats: typeof f.capacity === "number" && f.capacity > 0 ? f.capacity : null,
        available: Boolean(p.isAvailable) && low !== null,
        pickup_in_min: typeof p.etaInMin === "number" ? p.etaInMin : null,
        dropoff_in_min: trip > 0 ? Math.round(trip / 60) : null,
      })
    }
  products.sort((a, b) => (a.low ?? Infinity) - (b.low ?? Infinity))
  return { at, products, distance }
}

export function toEstimate(from: Point, to: Point, raw: { quotes: { at: string; body: unknown }[] }): Estimate {
  const quotes = raw.quotes.map((q) => toQuote(q.at, q.body))
  const meters = quotes.find((q) => q.distance)?.distance ?? null
  return {
    from,
    to,
    distance_km: meters ? Math.round(meters / 100) / 10 : null,
    quotes: quotes.map(({ distance: _, ...q }) => q),
    note: "NT dollars as Uber shows them before booking. A reserve quote has no trip time: plan the pickup from the drive time at that hour.",
  }
}

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

/** Runs the fare reader on the Mac. Throws Error("signed-out" | "challenge" | "busy" | ...) on its error codes. */
export function rideEstimate(a: { from: Point; to: Point; pickup_times?: string[] }): Estimate {
  for (const p of [a.from, a.to])
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lng) || Math.abs(p.lat) > 90 || Math.abs(p.lng) > 180) throw new Error("from and to need lat and lng")
  const times = a.pickup_times ?? []
  if (times.length > 6 || times.some((t) => !TIME.test(t))) throw new Error("pickup_times: at most 6, each YYYY-MM-DDTHH:MM in Taipei time")
  const arg = Buffer.from(JSON.stringify({ from: a.from, to: a.to, times })).toString("base64")
  let out: string
  if (process.env.UBEREATS_RIDE_FILE) out = readFileSync(process.env.UBEREATS_RIDE_FILE, "utf8")
  else
    try {
      out = execFileSync(
        process.env.UBEREATS_SSH_BIN ?? "ssh",
        [
          "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", process.env.UBEREATS_SAFARI_HOST ?? "workbench",
          // The Mac is Loki's: not when it is busy, and one fare read at a time (lockf -t 0 fails at once when another holds it).
          `load=$(sysctl -n vm.loadavg | awk '{print int($2)}'); if [ "$load" -ge 20 ]; then echo '{"error": "busy"}'; exit 1; fi; ` +
            "PATH=/opt/homebrew/bin:$HOME/.local/bin:$PATH lockf -t 0 /tmp/ubereats-ride.lock " +
            `uv run -q --no-project --python 3.12 --with playwright==1.57.0 python - ${arg} || { [ $? -eq 75 ] && echo '{"error": "busy"}'; exit 1; }`,
        ],
        { input: readFileSync(RIDE), maxBuffer: 16 * 1024 * 1024, timeout: 240_000 }
      ).toString()
    } catch (e) {
      const stdout = (e as { stdout?: Buffer }).stdout?.toString() ?? ""
      const code = /"error":\s*"([\w-]+)"/.exec(stdout)?.[1]
      throw new Error(code ?? "unreachable")
    }
  return toEstimate(a.from, a.to, JSON.parse(out))
}
