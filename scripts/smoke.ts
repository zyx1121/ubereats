// CI smoke test of the built npm command: made-up receipts in a folder, `node dist/ubereats.js sync`
// twice, then the MCP server over stdio. Run after `bun run build`; NODE picks the Node binary.
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { eatsHtml, rideHtml } from "../tests/fixtures"

const eml = (id: string, subject: string, html: string) =>
  [
    "From: Uber <noreply@uber.com>",
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString("base64")}?=`,
    `Message-ID: <${id}>`,
    "Date: Sun, 04 Oct 2026 05:20:00 +0000",
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(html).toString("base64"),
  ].join("\r\n")

const dir = mkdtempSync(join(tmpdir(), "ubereats-smoke-"))
const mail = join(dir, "mail")
execFileSync("mkdir", [mail])
writeFileSync(join(mail, "1.eml"), eml("a@mail.uber.com", "您星期三下午透過 Uber Eats 系統送出的訂單", eatsHtml({ store: "測試小吃", total: "$300.00", card: "1234", charged: "2026/10/4 下午 1:20", xid: "11111111-1111-1111-1111-111111111111" })))
writeFileSync(join(mail, "2.eml"), eml("b@mail.uber.com", "您於星期二晚上在 Uber 平台上搭乘的行程", rideHtml({ total: "$100.00" })))

const node = process.env.NODE ?? "node"
const env = { ...process.env, UBEREATS_DATA: join(dir, "data"), UBEREATS_MAIL: mail }
const run = (args: string[], input?: string) => execFileSync(node, ["dist/ubereats.js", ...args], { env, input, stdio: ["pipe", "pipe", "inherit"] }).toString()
const fail = (why: string) => {
  console.error(`smoke: ${why}`)
  process.exit(1)
}

const first = JSON.parse(run(["sync"]))
if (first.orders !== 2 || first.failed !== 0) fail(`first sync ${JSON.stringify(first)}`)
const again = JSON.parse(run(["sync"]))
if (again.orders !== 0 || !again.unchanged) fail(`second sync ${JSON.stringify(again)}`)

/** One MCP session: initialize, then the calls; returns the replies after initialize. */
const mcp = (calls: { name?: string; method?: string; arguments?: object }[]) => {
  const msgs = [
    { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } } },
    ...calls.map((c, i) => (c.method ? { jsonrpc: "2.0", id: i + 1, method: c.method } : { jsonrpc: "2.0", id: i + 1, method: "tools/call", params: { name: c.name, arguments: c.arguments ?? {} } })),
  ]
  const replies = run(["mcp"], msgs.map((m) => JSON.stringify(m)).join("\n") + "\n")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
  return replies.map((r) => {
    if (r.error || r.result?.isError) fail(`reply ${JSON.stringify(r)}`)
    return r.result.content ? JSON.parse(r.result.content[0].text) : r.result
  })
}

const version = JSON.parse(execFileSync("cat", ["package.json"]).toString()).version
const [init, list, spend, orders] = mcp([{ method: "tools/list" }, { name: "ubereats_spend" }, { name: "ubereats_orders", arguments: { kind: "eats" } }])
if (init.serverInfo.version !== version) fail(`serverInfo ${JSON.stringify(init.serverInfo)}`)
if (list.tools.length !== 8) fail("tools/list")
if (spend.total !== 400) fail(`spend ${JSON.stringify(spend)}`)
const id = orders[0].id
// The ledger on Node's node:sqlite: an even split, a split by amounts, debts, paying without a date or note.
const [, even, byAmount, debts, paid, after, status] = mcp([
  { name: "ubereats_split", arguments: { order_id: id, names: ["A", "B"] } },
  { name: "ubereats_split", arguments: { order_id: id, shares: [{ name: "A", amount: 120 }, { name: "B", amount: 80 }], note: "lunch" } },
  { name: "ubereats_debts" },
  { name: "ubereats_mark_paid", arguments: { order_id: id, name: "A", paid: true } },
  { name: "ubereats_debts", arguments: { include_paid: true } },
  { name: "ubereats_status" },
])
if (even.yours !== 100) fail(`even split ${JSON.stringify(even)}`)
if (byAmount.yours !== 100) fail(`split by amount ${JSON.stringify(byAmount)}`)
if (debts.people.length !== 2) fail(`debts ${JSON.stringify(debts)}`)
if (paid.updated !== 1) fail(`mark_paid ${JSON.stringify(paid)}`)
if (!after.shares.find((x: any) => x.name === "A").paid_at) fail(`paid ${JSON.stringify(after)}`)
if (status.open_shares !== 1 || status.mail !== "dir" || status.sync_error) fail(`status ${JSON.stringify(status)}`)
rmSync(dir, { recursive: true })
console.log(`smoke ok: sync ${first.orders} orders, spend ${spend.total}, ledger ok`)
