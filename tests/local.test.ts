// The npm package: mail from a folder, an mbox file or IMAP, the split ledger and the MCP tools.
// Made-up mail only; no test opens a connection.
import { describe, expect, test } from "bun:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { localDebts, localMarkPaid, localStatus, spend, split, usualStores } from "../src/ledger"
import { dataDir, server, sync } from "../src/local"
import { fromMbox, sourceOf } from "../src/mailbox"
import { handle } from "../src/rpc"
import { open } from "../src/store"
import { eatsHtml, invoiceHtml, rideHtml } from "./fixtures"

const SUBJECT_EATS = "您星期三下午透過 Uber Eats 系統送出的訂單"
const SUBJECT_RIDE = "您於星期二晚上在 Uber 平台上搭乘的行程"

/** A whole RFC 822 message, as a mailbox export holds it. */
const eml = (o: { id: string; from: string; subject: string; html: string; date?: string }) =>
  [
    `From: Uber <${o.from}>`,
    "To: you@example.com",
    `Subject: =?UTF-8?B?${Buffer.from(o.subject).toString("base64")}?=`,
    `Message-ID: <${o.id}>`,
    `Date: ${o.date ?? "Sun, 04 Oct 2026 05:20:00 +0000"}`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(o.html).toString("base64"),
    "",
  ].join("\r\n")

const order = (id: string, store: string, total: string, xid: string) =>
  eml({ id, from: "noreply@uber.com", subject: SUBJECT_EATS, html: eatsHtml({ store, total, card: "1234", charged: "2026/10/4 下午 1:20", xid }) })

const MAILS = [
  order("a@mail.uber.com", "測試小吃 一號店", "$300.00", "11111111-1111-1111-1111-111111111111"),
  order("b@mail.uber.com", "測試小吃 一號店", "$150.00", "22222222-2222-2222-2222-222222222222"),
  order("c@mail.uber.com", "測試咖啡", "$90.00", "33333333-3333-3333-3333-333333333333"),
  eml({ id: "d@mail.uber.com", from: "noreply@uber.com", subject: SUBJECT_RIDE, html: rideHtml({ total: "$100.00" }) }),
  eml({ id: "e@example.com", from: "friend@example.com", subject: SUBJECT_EATS, html: "<p>not from Uber</p>" }),
]

const scratch = () => mkdtempSync(join(tmpdir(), "ubereats-test-"))

describe("mail sources", () => {
  test("a folder of .eml files: Uber mail becomes orders, other mail is ignored, a second sync adds nothing", async () => {
    const dir = scratch()
    mkdirSync(join(dir, "sub"))
    MAILS.forEach((m, i) => writeFileSync(join(dir, i % 2 ? "sub" : "", `${i}.eml`), m))
    writeFileSync(join(dir, "notes.txt"), "not mail")
    const db = open(":memory:")
    const first = await sync(db, sourceOf(dir, undefined)!)
    expect(first).toMatchObject({ read: 4, orders: 4, failed: 0, known: 0 })
    const again = await sync(db, sourceOf(dir, undefined)!)
    expect(again).toMatchObject({ read: 0, orders: 0, known: 4 })
    rmSync(dir, { recursive: true })
  })

  test("an mbox file: split at From lines, quoted From lines restored", async () => {
    const dir = scratch()
    const note = "From: Uber <noreply@uber.com>\r\nSubject: x\r\n\r\n>From the archive\r\n>>From twice\r\n"
    const mbox = [...MAILS, note].map((m) => `From MAILER-DAEMON Thu Jan  1 00:00:00 2026\r\n${m}`).join("\r\n")
    writeFileSync(join(dir, "all.mbox"), mbox)
    const raws: string[] = []
    for await (const m of fromMbox(join(dir, "all.mbox"))) raws.push(Buffer.from(m.raw).toString("latin1"))
    expect(raws.length).toBe(6)
    expect(raws[5]).toContain("\r\nFrom the archive\r\n>From twice")
    const db = open(":memory:")
    const r = await sync(db, sourceOf(join(dir, "all.mbox"), undefined)!)
    expect(r).toMatchObject({ read: 5, orders: 4, skipped: 1, failed: 0 })
    rmSync(dir, { recursive: true })
  })

  test("an e-invoice attaches Uber's fees to the order charged that minute", async () => {
    const dir = scratch()
    writeFileSync(join(dir, "o.eml"), MAILS[0])
    writeFileSync(join(dir, "i.eml"), eml({ id: "i@uberegui.com", from: "noreply@uberegui.com", subject: "Uber 電子發票開立通知 ZZ-12345678", html: invoiceHtml }))
    const db = open(":memory:")
    const r = await sync(db, sourceOf(dir, undefined)!)
    expect(r.orders).toBe(1)
    expect(r.invoices + r.skipped).toBe(1)
    rmSync(dir, { recursive: true })
  })

  test("IMAP needs TLS, a user and a password; a missing path says what to give", () => {
    expect(() => sourceOf("imap://u@imap.example.com", "x")).toThrow(/imaps/)
    expect(() => sourceOf("imaps://imap.example.com", "x")).toThrow(/user/)
    expect(() => sourceOf("imaps://u@imap.example.com", undefined)).toThrow(/UBEREATS_IMAP_PASSWORD/)
    expect(sourceOf("imaps://me%40example.com@imap.example.com/Receipts", "pw")).toEqual({
      kind: "imap",
      host: "imap.example.com",
      port: 993,
      user: "me@example.com",
      password: "pw",
      mailbox: "Receipts",
    })
    expect(() => sourceOf("/no/such/path", undefined)).toThrow(/does not exist/)
    expect(sourceOf(undefined, undefined)).toBeNull()
  })
})

describe("the ledger", () => {
  const loaded = async () => {
    const dir = scratch()
    MAILS.forEach((m, i) => writeFileSync(join(dir, `${i}.eml`), m))
    const db = open(":memory:")
    await sync(db, sourceOf(dir, undefined)!)
    rmSync(dir, { recursive: true })
    const id = (store: string, total: number) => db.query<{ id: string }, [string, number]>("select id from orders where store = ? and total = ?").get(store, total)!.id
    return { db, big: id("測試小吃 一號店", 30000) }
  }

  test("usual stores, by number of orders", async () => {
    const { db } = await loaded()
    const top = usualStores(db, {})
    expect(top[0]).toMatchObject({ store: "測試小吃 一號店", orders: 2, total: 450, average: 225 })
    expect(top[1]).toMatchObject({ store: "測試咖啡", orders: 1 })
  })

  test("an even split, debts, paying, and your own share of the spend", async () => {
    const { db, big } = await loaded()
    expect(split(db, { order_id: big, names: ["小明", "小華"] })).toMatchObject({ total: 300, yours: 100, shares: [{ name: "小明", amount: 100 }, { name: "小華", amount: 100 }] })
    expect(localDebts(db, {}).people.map((p) => [p.name, p.open])).toEqual([["小明", 100], ["小華", 100]])
    localMarkPaid(db, { order_id: big, name: "小明", paid: true, date: "2026-10-05" })
    expect(localDebts(db, { include_paid: true }).people.find((p) => p.name === "小明")!.open).toBe(0)
    const s = spend(db, {})
    expect(s.friends_share).toBe(200)
    expect(s.own_share).toBe(s.total - 200)
    // Splitting again replaces the unpaid share and keeps the paid one.
    split(db, { order_id: big, shares: [{ name: "小華", amount: 120 }] })
    const shares = localDebts(db, { include_paid: true }).shares.map((x) => [x.name, x.amount, Boolean(x.paid_at)])
    expect(shares).toContainEqual(["小明", 100, true])
    expect(shares).toContainEqual(["小華", 120, false])
    expect(localStatus(db).open_shares).toBe(1)
  })

  test("a split is checked", async () => {
    const { db, big } = await loaded()
    expect(() => split(db, { order_id: "nope", names: ["a"] })).toThrow(/no such order/)
    expect(() => split(db, { order_id: big, shares: [{ name: "a", amount: 400 }] })).toThrow(/more than the order total/)
    expect(() => split(db, { order_id: big, shares: [{ name: "a", amount: 1 }, { name: "a", amount: 1 }] })).toThrow(/twice/)
    expect(() => split(db, { order_id: big })).toThrow(/shares/)
  })
})

describe("the MCP server", () => {
  test("tools and instructions name no one, and a read tool syncs first", async () => {
    const dir = scratch()
    MAILS.forEach((m, i) => writeFileSync(join(dir, `${i}.eml`), m))
    const db = open(":memory:")
    const s = server(db, sourceOf(dir, undefined)!)
    const init = (await handle(db, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, s)) as any
    const list = (await handle(db, { jsonrpc: "2.0", id: 2, method: "tools/list" }, s)) as any
    const text = JSON.stringify([init, list])
    expect(text.match(/Loki|kilo|finance|satchel|zyx\.tw|workbench/gi)).toBeNull()
    expect(list.result.tools.map((t: any) => t.name)).toContain("ubereats_split")
    const call = (await handle(db, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ubereats_usual", arguments: {} } }, s)) as any
    expect(JSON.parse(call.result.content[0].text)[0].store).toBe("測試小吃 一號店")
    rmSync(dir, { recursive: true })
  })

  test("with no mailbox set, sync says how to set one", async () => {
    const db = open(":memory:")
    const s = server(db, null)
    const r = (await handle(db, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "ubereats_sync", arguments: {} } }, s)) as any
    expect(r.result.isError).toBe(true)
    expect(r.result.content[0].text).toMatch(/init/)
  })

  test("the data directory is fixed per person and UBEREATS_DATA moves it", () => {
    expect(dataDir({ UBEREATS_DATA: "/x" }, "linux", "/h")).toBe("/x")
    expect(dataDir({}, "linux", "/h")).toBe("/h/.local/share/ubereats-mcp")
    expect(dataDir({}, "darwin", "/h")).toBe("/h/Library/Application Support/ubereats-mcp")
  })
})
