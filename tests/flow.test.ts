// The store end to end, offline: mail saved, Uber's list merged, finance reconciled, tools answering.
import { describe, expect, test } from "bun:test"
import { save } from "../src/collect"
import { merge, toOrder, type ApiOrder } from "../src/detail"
import type { Row } from "../src/finance"
import { handle } from "../src/mcp"
import { parse } from "../src/parse"
import { debts, report, spend, usual } from "../src/query"
import { reconcile } from "../src/reconcile"
import { open } from "../src/store"
import { apiOrder, eatsHtml, invoiceHtml, mail } from "./fixtures"

const xid = "11111111-2222-3333-4444-555555555555"
const uuid = "99999999-8888-7777-6666-555555555555"

function seeded() {
  const db = open(":memory:")
  const receipt = parse(mail("noreply@uber.com", "您星期三下午透過 Uber Eats 系統送出的訂單", eatsHtml({ store: "測試小吃 一號店", total: "$300.00", card: "1234", charged: "2026/10/4 下午 1:20", xid })))
  save(db, receipt, "m1@test", true)
  save(db, parse(mail("noreply@uberegui.com", "電子發票開立通知 - ZZ12345678", invoiceHtml.replace("13:20:11", "13:20:59"))), "m2@test", true)
  const list = [
    apiOrder({
      uuid,
      store: "測試小吃 一號店",
      completedAt: "2026-10-04T05:19:00Z",
      total: 30000,
      people: [
        { name: "我 (您本人)", items: [{ title: "紅茶", price: 5000 }] },
        { name: "朋友甲", items: [{ title: "綠茶", price: 2500, qty: 2 }, { title: "奶茶", price: 4000, option: 1000 }] },
        { name: "朋友乙", items: [{ title: "紅茶", price: 5000 }] },
      ],
    }),
    apiOrder({ uuid: "joined-1", store: "別人的店", completedAt: "2026-10-05T05:00:00Z", total: 90000, creator: false, people: [{ name: "我 (您本人)", items: [{ title: "紅茶", price: 5000 }] }, { name: "主揪", items: [] }] }),
  ]
  merge(db, list.map(toOrder).filter((o): o is ApiOrder => o !== null))
  return db
}

const row = (id: number, o: Partial<Row>): Row => ({
  id,
  account_id: "card-a",
  date: "2026-10-04",
  amount: 0,
  description: "",
  merchant: null,
  kind: "expense",
  category: null,
  provisional: false,
  note: null,
  ...o,
})

describe("store", () => {
  test("mail and Uber's list become one order with items, fees and shares", () => {
    const db = seeded()
    const o = db.query<any, []>("select * from orders where kind = 'eats' and creator = 1").get()
    expect(o.id).toBe(uuid)
    expect(o.xid).toBe(xid)
    expect(o.invoice).toBe("ZZ12345678")
    expect(JSON.parse(o.items)).toHaveLength(3)
    expect(JSON.parse(o.fees).map((f: { label: string }) => f.label)).toEqual(["外送費", "會員優惠"])
    const d = debts(db, {})
    expect(d.people.map((p) => [p.uber_name, p.open])).toEqual([
      ["朋友甲", 100],
      ["朋友乙", 50],
    ])
    // Merging again adds no debt twice and keeps paid state.
    db.query("update shares set paid_at = '2026-10-10' where uber_name = '朋友乙'").run()
    merge(db, [toOrder(apiOrder({ uuid, store: "測試小吃 一號店", completedAt: "2026-10-04T05:19:00Z", total: 30000, people: [{ name: "朋友乙", items: [{ title: "紅茶", price: 5000 }] }] }))!])
    expect(debts(db, { include_paid: true }).shares).toHaveLength(2)
    expect(debts(db, {}).people.map((p) => p.uber_name)).toEqual(["朋友甲"])
  })

  test("a receipt that comes after Uber's list named the order joins that order, not a second one", () => {
    const db = open(":memory:")
    merge(db, [toOrder(apiOrder({ uuid, store: "測試小吃 一號店", completedAt: "2026-10-04T05:19:00Z", total: 30000, people: [{ name: "我 (您本人)", items: [{ title: "紅茶", price: 5000 }] }] }))!])
    save(db, parse(mail("noreply@uber.com", "您星期三下午透過 Uber Eats 系統送出的訂單", eatsHtml({ store: "測試小吃 一號店", total: "$300.00", card: "1234", charged: "2026/10/4 下午 1:20", xid }))), "m1@test", true)
    const rows = db.query<{ id: string; xid: string; message_id: string }, []>("select id, xid, message_id from orders where kind = 'eats'").all()
    expect(rows).toEqual([{ id: uuid, xid, message_id: "m1@test" }])
    // The same receipt again changes nothing.
    save(db, parse(mail("noreply@uber.com", "您星期三下午透過 Uber Eats 系統送出的訂單", eatsHtml({ store: "測試小吃 一號店", total: "$300.00", card: "1234", charged: "2026/10/4 下午 1:20", xid }))), "m1@test", true)
    expect(db.query<{ n: number }, []>("select count(*) as n from orders").get()!.n).toBe(1)
    // A receipt of another amount, or hours later, stays its own order.
    save(db, parse(mail("noreply@uber.com", "您星期三下午透過 Uber Eats 系統送出的訂單", eatsHtml({ store: "測試小吃 一號店", total: "$310.00", card: "1234", charged: "2026/10/4 下午 1:25", xid: "aaaaaaaa-2222-3333-4444-555555555555" }))), "m3@test", true)
    expect(db.query<{ n: number }, []>("select count(*) as n from orders").get()!.n).toBe(2)
  })

  test("a receipt joins the closest order that was not cancelled", () => {
    const db = open(":memory:")
    const listed = (id: string, at: string) =>
      merge(db, [toOrder(apiOrder({ uuid: id, store: "測試小吃 一號店", completedAt: at, total: 30000, people: [{ name: "我 (您本人)", items: [{ title: "紅茶", price: 5000 }] }] }))!])
    listed("aaaaaaaa-0000-0000-0000-000000000001", "2026-10-04T03:00:00Z")
    listed("aaaaaaaa-0000-0000-0000-000000000002", "2026-10-04T05:00:00Z")
    listed("aaaaaaaa-0000-0000-0000-000000000003", "2026-10-04T05:18:00Z")
    db.query("update orders set cancelled = 1 where id = 'aaaaaaaa-0000-0000-0000-000000000003'").run()
    save(db, parse(mail("noreply@uber.com", "您星期三下午透過 Uber Eats 系統送出的訂單", eatsHtml({ store: "測試小吃 一號店", total: "$300.00", card: "1234", charged: "2026/10/4 下午 1:20", xid }))), "m1@test", true)
    expect(db.query<{ id: string }, [string]>("select id from orders where xid = ?").get(xid)?.id).toBe("aaaaaaaa-0000-0000-0000-000000000002")
  })

  test("spend leaves out what friends owe; usual counts only Loki's own items", () => {
    const db = seeded()
    const s = spend(db, { month: "2026-10" })
    expect([s.total, s.own_share, s.friends_share]).toEqual([300, 150, 150])
    expect(usual(db, { store: "測試" })).toEqual([{ store: "測試小吃 一號店", title: "紅茶", times: 1, qty: 1, spent: 50 }])
  })

  test("reconcile matches the charge, writes no note without --write, and reports both ways", async () => {
    const db = seeded()
    const rows = [
      row(1, { date: "2026-10-05", amount: -30000, description: "優步－測試小吃一號" }),
      row(2, { date: "2026-10-20", amount: -12300, description: "優步－不存在的店" }),
    ]
    const r = await reconcile(db, { write: false, rows })
    expect(r.matched).toBe(1)
    expect(db.query<{ finance_id: number }, [string]>("select finance_id from orders where id = ?").get(uuid)?.finance_id).toBe(1)
    const rep = report(db)
    expect(rep.charges_without_order.map((c: any) => c.finance_id)).toEqual([2])
    // The joined group order is paid by its creator: never an order without a charge.
    expect(rep.orders_without_charge).toEqual([])
  })

  test("a notice with no merchant is paired but gets no note until a row names Uber", async () => {
    const db = seeded()
    const calls: [number, string][] = []
    const setNote = async (id: number, note: string) => void calls.push([id, note])
    const notice = row(1, { date: "2026-10-05", amount: -30000, description: "國泰刷卡 餐飲", provisional: true })
    const r1 = await reconcile(db, { rows: [notice], setNote })
    expect(r1.matched).toBe(1)
    expect(calls).toEqual([])
    const statement = row(2, { date: "2026-10-05", amount: -30000, description: "優步－測試小吃一號" })
    const r2 = await reconcile(db, { rows: [statement], setNote })
    expect(r2.notes).toBe(1)
    expect(calls.map((c) => c[0])).toEqual([2])
  })

  test("a note we wrote is cleared when the order moves to another row, but not a changed one", async () => {
    const db = seeded()
    const calls: [number, string][] = []
    const setNote = async (id: number, note: string) => void calls.push([id, note])
    const a = row(1, { date: "2026-10-05", amount: -30000, description: "優步－測試小吃一號" })
    await reconcile(db, { rows: [a], setNote })
    const ours = calls[0][1]
    calls.length = 0
    // The pairing moves to row 3; row 1 still carries our exact note.
    const b = row(3, { date: "2026-10-05", amount: -30000, description: "優步－測試小吃一號" })
    await reconcile(db, { rows: [{ ...a, note: ours, amount: -1 }, b], setNote })
    expect(calls).toEqual([[1, ""], [3, ours]])
    // Now it moves again, but row 3 was edited by a person: leave it.
    calls.length = 0
    const c = row(4, { date: "2026-10-05", amount: -30000, description: "優步－測試小吃一號" })
    await reconcile(db, { rows: [{ ...b, note: "mine", amount: -1 }, c], setNote })
    expect(calls).toEqual([[4, ours]])
  })

  test("a note is cleared from its row even when a run without --write or a failed clear moved the link first", async () => {
    const db = seeded()
    const calls: [number, string][] = []
    const setNote = async (id: number, note: string) => void calls.push([id, note])
    const a = row(1, { date: "2026-10-05", amount: -30000, description: "優步－測試小吃一號" })
    const b = row(3, { date: "2026-10-05", amount: -30000, description: "優步－測試小吃一號" })
    await reconcile(db, { rows: [a], setNote })
    const ours = calls[0][1]
    // A run that writes nothing moves the link to row 3.
    await reconcile(db, { write: false, rows: [{ ...a, note: ours, amount: -1 }, b], setNote })
    // A run whose clear fails keeps the row to clear for the next run.
    const failing = async () => { throw new Error("finance down") }
    await expect(reconcile(db, { rows: [{ ...a, note: ours, amount: -1 }, b], setNote: failing })).rejects.toThrow(/finance down/)
    calls.length = 0
    await reconcile(db, { rows: [{ ...a, note: ours, amount: -1 }, b], setNote })
    expect(calls).toEqual([[1, ""], [3, ours]])
  })

  test("a repayment that names a friend settles their oldest shares when the sum is exact", async () => {
    const db = seeded()
    db.query("update people set note = '尾碼4321' where uber_name = '朋友甲'").run()
    const rows = [row(5, { date: "2026-10-08", amount: 10000, description: "轉帳存入 尾碼4321", account_id: "bank", kind: "income" })]
    const r = await reconcile(db, { write: false, rows })
    expect(r.repaid).toBe(1)
    expect(debts(db, {}).people.map((p) => p.uber_name)).toEqual(["朋友乙"])
  })
})

describe("mcp", () => {
  test("lists the tools and answers a call; a bad argument is an error result, not a crash", async () => {
    const db = seeded()
    const list = (await handle(db, { jsonrpc: "2.0", id: 1, method: "tools/list" })) as any
    expect(list.result.tools.map((t: any) => t.name)).toContain("ubereats_debts")
    const ok = (await handle(db, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "ubereats_spend", arguments: { month: "2026-10" } } })) as any
    expect(JSON.parse(ok.result.content[0].text).total).toBe(300)
    const bad = (await handle(db, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ubereats_spend", arguments: { month: "March" } } })) as any
    expect(bad.result.isError).toBe(true)
    expect(await handle(db, { jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull()
  })
})

describe("detail tries", () => {
  test("a Mac that is asleep costs no try; Uber refusing does", async () => {
    const { detail } = await import("../src/detail")
    const { mkdtempSync, writeFileSync } = await import("node:fs")
    const { join } = await import("node:path")
    const { tmpdir } = await import("node:os")
    const db = open(":memory:")
    save(db, parse(mail("noreply@uber.com", "您星期三下午透過 Uber Eats 系統送出的訂單", eatsHtml({ store: "測試小吃", total: "$100.00", card: "1234", charged: "2026/10/4 下午 1:20", xid }))), "m@test", true)
    const tries = () => db.query<{ t: number }, []>("select detail_tries as t from orders").get()!.t
    const file = join(mkdtempSync(join(tmpdir(), "ue-")), "fetch.json")
    try {
      // Not reachable: no try.
      process.env.UBEREATS_SSH_BIN = "/bin/false"
      expect(() => detail(db)).toThrow("unreachable")
      expect(tries()).toBe(0)
      process.env.UBEREATS_FETCH_FILE = file
      writeFileSync(file, "{")
      expect(() => detail(db)).toThrow()
      expect(tries()).toBe(1)
      writeFileSync(file, JSON.stringify({ orders: [] }))
      detail(db)
      expect(tries()).toBe(2)
    } finally {
      delete process.env.UBEREATS_FETCH_FILE
      delete process.env.UBEREATS_SSH_BIN
    }
  })
})
