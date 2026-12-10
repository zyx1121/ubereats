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
if (again.orders !== 0 || again.known !== 2) fail(`second sync ${JSON.stringify(again)}`)

const out = run(
  ["mcp"],
  [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } } },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "ubereats_spend", arguments: {} } },
  ]
    .map((m) => JSON.stringify(m))
    .join("\n") + "\n"
)
const replies = out.trim().split("\n").map((l) => JSON.parse(l))
const version = JSON.parse(execFileSync("cat", ["package.json"]).toString()).version
if (replies[0].result.serverInfo.version !== version) fail(`serverInfo ${JSON.stringify(replies[0].result.serverInfo)}`)
if (replies[1].result.tools.length !== 8) fail("tools/list")
const spend = JSON.parse(replies[2].result.content[0].text)
if (spend.total !== 400) fail(`spend ${JSON.stringify(spend)}`)
rmSync(dir, { recursive: true })
console.log(`smoke ok: ${node === "node" ? process.version : node}, sync ${first.orders} orders, spend ${spend.total}`)
