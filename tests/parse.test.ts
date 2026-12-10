import { describe, expect, test } from "bun:test"
import { lines, money, parse, taipei } from "../src/parse"
import { eatsHtml, invoiceHtml, mail, rideHtml } from "./fixtures"

describe("money and time", () => {
  test("amounts become cents", () => {
    expect(money("$1,159.00")).toBe(115900)
    expect(money("-$17.00")).toBe(-1700)
    expect(money("$-40")).toBe(-4000)
    expect(money("($15.00)")).toBeNull()
    expect(money("總計")).toBeNull()
  })
  test("Taipei wall clock with 上午 and 下午", () => {
    expect(taipei("2026 年 10 月 4 日 , 下午 1:05")).toBe("2026-10-04T13:05:00+08:00")
    expect(taipei("2026/10/4 上午 12:30")).toBe("2026-10-04T00:30:00+08:00")
    expect(taipei("2026/10/4 下午 12:30")).toBe("2026-10-04T12:30:00+08:00")
    expect(taipei("nothing")).toBeNull()
  })
  test("lines are NFKC, so full-width text and NBSP compare", () => {
    expect(lines("<p>Ｔａｃｏ 店</p>")).toEqual(["Taco 店"])
  })
})

describe("parse", () => {
  const xid = "11111111-2222-3333-4444-555555555555"
  test("an Eats receipt", () => {
    const p = parse(mail("noreply@uber.com", "您星期三下午透過 Uber Eats 系統送出的訂單", eatsHtml({ store: "測試小吃 一號店", total: "$305.00", card: "1234", charged: "2026/10/4 下午 1:20", xid, savings: "$85.00" })))
    expect(p).toEqual({
      kind: "eats",
      key: xid,
      store: "測試小吃 一號店",
      placedAt: "2026-10-04T13:05:00+08:00",
      chargedAt: "2026-10-04T13:20:00+08:00",
      total: 30500,
      savings: 8500,
      payments: [{ method: "Apple Pay Mastercard", last4: "1234", amount: 30500 }],
    })
  })
  test("a group invitation is not a receipt", () => {
    expect(parse(mail("noreply@uber.com", "加入某人的團購訂單的團購訂單，一起透過 Uber Eats 下單！", "<p>hi</p>")).kind).toBe("skip")
  })
  test("a ride, and a ride whose charge was only a hold", () => {
    const ride = parse(mail("noreply@uber.com", "您於星期二晚上在 Uber 平台上搭乘的行程", rideHtml({ total: "$100.00" })))
    expect(ride.kind === "ride" && [ride.store, ride.total, ride.savings]).toEqual(["測試車隊 一號", 10000, 5000])
    const held = parse(mail("noreply@uber.com", "您於星期二晚上在 Uber 平台上搭乘的行程", rideHtml({ total: "$3.00", hold: true })))
    expect(held.kind === "ride" && held.total).toBe(0)
  })
  test("an e-invoice with Uber's fee lines", () => {
    const p = parse(mail("noreply@uberegui.com", "電子發票開立通知 (e-Invoice Issuance Notice) - ZZ12345678", invoiceHtml))
    expect(p).toEqual({
      kind: "invoice",
      number: "ZZ12345678",
      issuedAt: "2026-10-04T13:20:11+08:00",
      total: 2000,
      lines: [
        { name: "外送費", amount: 6000 },
        { name: "送餐優惠", amount: -4000 },
      ],
    })
  })
  test("other senders are skipped", () => {
    expect(parse(mail("someone@example.com", "Uber Eats 訂單", "<p>總計</p><p>$1</p>")).kind).toBe("skip")
  })
})
