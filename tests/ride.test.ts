import { expect, test } from "bun:test"
import { writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fareRange, rideEstimate, toEstimate } from "../src/ride"

const meta = (m: number) => JSON.stringify({ upfrontFare: { unmodifiedDistance: m } })
const product = (name: string, fare: string, extra: object = {}) => ({
  displayName: name,
  estimatedTripTime: 0,
  etaInMin: null,
  isAvailable: true,
  fares: [{ capacity: 4, fare, fareAmountE5: 0, meta: meta(12345) }],
  ...extra,
})
const now = {
  data: {
    products: {
      tiers: [
        { title: "a", products: [product("Comfort", "$1,200", { estimatedTripTime: 1800, etaInMin: 5 }), product("Taxi", "$400-520", { etaInMin: 8, estimatedTripTime: 2000 })] },
        { title: "b", products: [product("XL", "Pick a time", { isAvailable: false }), { ...product("Parcel", "$300"), fares: [{ capacity: 0, fare: "$300" }] }] },
      ],
    },
  },
}
const reserve = { data: { products: { tiers: [{ title: "a", products: [product("Standard", "$650")] }] } } }
const refused = { errors: [{ message: "not found", extensions: { title: "Rides are unavailable", subtitle: "Try later" } }], data: null }

test("fare text to a range", () => {
  expect(fareRange("$1,156")).toEqual([1156, 1156])
  expect(fareRange("$430-550")).toEqual([430, 550])
  expect(fareRange("選擇時間")).toEqual([null, null])
})

test("quotes: cheapest first, minutes, distance, errors", () => {
  const from = { lat: 24.1, lng: 120.1 }
  const to = { lat: 24.2, lng: 120.2 }
  const e = toEstimate(from, to, { quotes: [{ at: "now", body: now }, { at: "2030-01-01T08:00", body: reserve }, { at: "2030-01-01T09:00", body: refused }] })
  expect(e.distance_km).toBe(12.3)
  const [n, r, x] = e.quotes
  expect(n.products.map((p) => p.name)).toEqual(["Taxi", "Comfort", "XL"])
  expect(n.products[1]).toMatchObject({ low: 1200, high: 1200, pickup_in_min: 5, dropoff_in_min: 30, available: true })
  expect(n.products[2]).toMatchObject({ low: null, available: false })
  expect(r.products[0]).toMatchObject({ name: "Standard", low: 650, dropoff_in_min: null })
  expect(x).toMatchObject({ products: [], error: "Rides are unavailable: Try later" })
})

test("input checks and the fetched file", () => {
  const from = { lat: 24.1, lng: 120.1 }
  expect(() => rideEstimate({ from, to: { lat: 999, lng: 0 } })).toThrow("lat and lng")
  expect(() => rideEstimate({ from, to: from, pickup_times: ["tomorrow"] })).toThrow("pickup_times")
  const file = join(tmpdir(), `ride-${process.pid}.json`)
  writeFileSync(file, JSON.stringify({ quotes: [{ at: "now", body: now }] }))
  process.env.UBEREATS_RIDE_FILE = file
  try {
    expect(rideEstimate({ from, to: from }).quotes[0].products).toHaveLength(3)
  } finally {
    delete process.env.UBEREATS_RIDE_FILE
  }
})
