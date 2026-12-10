// The MCP server: JSON-RPC over stdio, newline-delimited. It reads the store; the only
// writes are to the debt ledger (paid state, real names). It never calls Uber.
import type { Database } from "bun:sqlite"
import { debts, markPaid, orders, report, setPerson, spend, status, usual } from "./query"

type Tool = { name: string; description: string; inputSchema: object; run: (db: Database, a: any) => unknown; readOnly: boolean }

const obj = (properties: Record<string, object>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false })
const month = { type: "string", pattern: "^\\d{4}(-\\d{2})?$", description: "YYYY-MM or YYYY; leave out for all time" }

export const TOOLS: Tool[] = [
  {
    name: "ubereats_orders",
    description: "Uber orders newest first: Eats orders (store, items per person, fees, savings), rides and Uber One charges, with the finance row each one matched. Amounts in NT dollars.",
    inputSchema: obj({ month, store: { type: "string" }, kind: { type: "string", enum: ["eats", "ride", "membership"] }, limit: { type: "integer", minimum: 1, maximum: 500 } }),
    run: orders,
    readOnly: true,
  },
  {
    name: "ubereats_spend",
    description: "Spending on Uber in a period: total, Loki's own share (group-order shares friends owe are taken out), totals per kind and the top stores.",
    inputSchema: obj({ month, top: { type: "integer", minimum: 1, maximum: 50 } }),
    run: spend,
    readOnly: true,
  },
  {
    name: "ubereats_usual",
    description: "What Loki usually orders: his own items, most often first, optionally at one store or in one period.",
    inputSchema: obj({ store: { type: "string" }, month, top: { type: "integer", minimum: 1, maximum: 100 } }),
    run: usual,
    readOnly: true,
  },
  {
    name: "ubereats_debts",
    description: "Who still owes Loki for group orders he paid: open total per person and each share (order, items, amount, paid date). Filter by Uber name or real name.",
    inputSchema: obj({ person: { type: "string" }, include_paid: { type: "boolean" } }),
    run: debts,
    readOnly: true,
  },
  {
    name: "ubereats_mark_paid",
    description: "Mark one share paid (or unpaid with paid=false). Take order_id and uber_name from ubereats_debts; finance_id is the repayment's finance row when known.",
    inputSchema: obj(
      {
        order_id: { type: "string" },
        uber_name: { type: "string" },
        paid: { type: "boolean" },
        date: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
        finance_id: { type: "integer" },
        note: { type: "string", maxLength: 200 },
      },
      ["order_id", "uber_name", "paid"]
    ),
    run: markPaid,
    readOnly: false,
  },
  {
    name: "ubereats_set_person",
    description: "Set a friend's real name, and a note: text their bank transfers carry (a name or the account's last digits), which lets the next run match their repayments.",
    inputSchema: obj({ uber_name: { type: "string" }, real_name: { type: "string", maxLength: 100 }, note: { type: "string", maxLength: 100 } }, ["uber_name"]),
    run: setPerson,
    readOnly: false,
  },
  {
    name: "ubereats_reconcile",
    description: "The cross-check with finance.zyx.tw from the last run: card charges with no order, orders with no charge (once the card's statement is past the order), orders still waiting for a statement, and which card is which account.",
    inputSchema: obj({}),
    run: report,
    readOnly: true,
  },
  {
    name: "ubereats_status",
    description: "Counts (orders, orders without items, unverified mail, open shares) and the last runs of the collector.",
    inputSchema: obj({}),
    run: status,
    readOnly: true,
  },
]

export async function handle(db: Database, msg: any): Promise<object | null> {
  const id = msg?.id
  const reply = (result: object) => ({ jsonrpc: "2.0", id, result })
  switch (msg?.method) {
    case "initialize":
      return reply({
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "ubereats", version: "2.0.0" },
        instructions: "Loki's Uber orders, collected from receipt mail on kilo and cross-checked with finance.zyx.tw. Amounts are NT dollars. Read only, except the debt ledger.",
      })
    case "tools/list":
      return reply({
        tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: t.readOnly } })),
      })
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === msg.params?.name)
      if (!tool) return { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool ${msg.params?.name}` } }
      try {
        const result = tool.run(db, msg.params?.arguments ?? {})
        return reply({ content: [{ type: "text", text: JSON.stringify(result) }] })
      } catch (e) {
        return reply({ content: [{ type: "text", text: (e as Error).message }], isError: true })
      }
    }
    case "ping":
      return reply({})
    default:
      return id === undefined ? null : { jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } }
  }
}

export async function serve(db: Database) {
  let buf = ""
  for await (const chunk of Bun.stdin.stream()) {
    buf += new TextDecoder().decode(chunk)
    let nl: number
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      let msg: unknown
      try {
        msg = JSON.parse(line)
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } })}\n`)
        continue
      }
      const out = await handle(db, msg)
      if (out) process.stdout.write(`${JSON.stringify(out)}\n`)
    }
  }
}
