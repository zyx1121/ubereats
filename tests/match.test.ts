import { describe, expect, test } from "bun:test"
import { assign, chargeStore, learnCards, noteFor, storeCost, type Charge, type Order } from "../src/match"

const order = (id: string, store: string, day: string, total: number, card = "1111", kind = "eats"): Order => ({ id, kind, store, day, total, card })
const charge = (id: number, description: string, date: string, amount: number, account = "card-a"): Charge => ({ id, account, date, amount, description, provisional: false })

describe("store text", () => {
  test("full-width, truncated, with a card trailer", () => {
    expect(chargeStore("優步－Ｔｅｓｔ小吃A1111 TAIPEI")).toBe("test小吃")
    expect(storeCost(order("o", "Test小吃 一號店", "2026-10-04", 100), charge(1, "優步－Ｔｅｓｔ小", "2026-10-04", -100))).toBe(0)
  })
  test("a ride's charge never matches an Eats order, Uber One never a meal", () => {
    expect(storeCost(order("o", "測試小吃", "2026-10-04", 100), charge(1, "優步－測試車隊A1111 TAIPEI", "2026-10-04", -100))).toBeGreaterThan(1000)
    expect(storeCost(order("o", "測試小吃", "2026-10-04", 100), charge(1, "優食台灣股份有限公司", "2026-10-04", -100))).toBeGreaterThan(1000)
    expect(storeCost(order("m", "Uber One", "2026-10-04", 100, "1111", "membership"), charge(1, "優食台灣股份有限公司", "2026-10-04", -100))).toBe(0)
  })
  test("a notice with no merchant is a weaker candidate", () => {
    expect(storeCost(order("o", "測試小吃", "2026-10-04", 100), charge(1, "國泰刷卡 餐飲", "2026-10-04", -100))).toBe(1)
  })
})

describe("assign", () => {
  test("2 same-amount orders on one day go to the charges that name them, not first come", () => {
    const orders = [order("a", "甲店", "2026-10-04", 20000), order("b", "乙店", "2026-10-04", 20000)]
    const charges = [charge(1, "優步－乙店", "2026-10-04", -20000), charge(2, "優步－甲店", "2026-10-05", -20000)]
    expect(assign(orders, charges).map((p) => [p.order, p.charge]).sort()).toEqual([
      ["a", 2],
      ["b", 1],
    ])
  })
  test("amount, window and card account must agree", () => {
    const o = [order("a", "甲店", "2026-10-04", 20000)]
    expect(assign(o, [charge(1, "優步－甲店", "2026-10-04", -20001)])).toEqual([])
    expect(assign(o, [charge(1, "優步－甲店", "2026-10-12", -20000)])).toEqual([])
    expect(assign(o, [charge(1, "優步－甲店", "2026-10-04", -20000, "card-b")], new Map([["1111", "card-a"]]))).toEqual([])
  })
  test("cards are learned from pairs whose text names the store", () => {
    const orders = [order("a", "甲店", "2026-10-04", 100), order("b", "乙店", "2026-10-06", 200)]
    const charges = [charge(1, "優步－甲店", "2026-10-04", -100, "card-z"), charge(2, "優步－乙店", "2026-10-06", -200, "card-z")]
    expect(learnCards(orders, charges, assign(orders, charges))).toEqual(new Map([["1111", "card-z"]]))
  })
})

test("notes", () => {
  const items = JSON.stringify([{ name: "我 (您本人)", items: [{ title: "紅茶", qty: 2 }] }])
  expect(noteFor({ kind: "eats", store: "甲店", items, group_order: 0 })).toBe("Uber Eats: 甲店 (紅茶 x2)")
  expect(noteFor({ kind: "eats", store: "甲店", items: "[{},{},{}]", group_order: 1 })).toBe("Uber Eats: 甲店 (group order, 3 people)")
  expect(noteFor({ kind: "ride", store: "測試車隊", items: null, group_order: 0 })).toBe("Uber ride: 測試車隊")
})
