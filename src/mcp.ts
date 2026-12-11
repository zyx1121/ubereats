// The MCP server: JSON-RPC over stdio, newline-delimited. It reads the store; the only
// writes are to the debt ledger (paid state, real names). Only ubereats_ride_estimate calls
// Uber, read only, on the Mac when a person asks.
import { rideEstimate } from "./ride"
import { debts, markPaid, orders, report, setPerson, spend, status, usual } from "./query"
import type { Database } from "./db"
import { handle as rpcHandle, month, obj, serve as rpcServe, type Server, type Tool } from "./rpc"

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
    name: "ubereats_ride_estimate",
    description:
      "Uber ride fares for a trip, read live from Uber with Loki's Safari session on his Mac: every ride type now (fare, pickup wait, minutes to drop-off) and at each reserve pickup time (Uber Reserve fare; Uber gives no trip time there). Read only: never requests or reserves a ride. Takes about 30 seconds. Errors: busy (the Mac is loaded or another read runs), signed-out (Loki must sign in at m.uber.com in Safari), challenge (Uber's bot check).",
    inputSchema: obj(
      {
        from: obj({ lat: { type: "number" }, lng: { type: "number" } }, ["lat", "lng"]),
        to: obj({ lat: { type: "number" }, lng: { type: "number" } }, ["lat", "lng"]),
        pickup_times: { type: "array", maxItems: 6, items: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$" }, description: "Reserve pickup times, YYYY-MM-DDTHH:MM in Taipei time" },
      },
      ["from", "to"]
    ),
    run: (_db, a) => rideEstimate(a),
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

const HOSTED: Server = {
  name: "ubereats",
  version: "2.0.0",
  instructions: "Loki's Uber orders, collected from receipt mail on kilo and cross-checked with finance.zyx.tw, and live ride fares (ubereats_ride_estimate). Amounts are NT dollars. Read only, except the debt ledger.",
  tools: TOOLS,
}

export const handle = (db: Database, msg: any) => rpcHandle(db, msg, HOSTED)
export const serve = (db: Database) => rpcServe(db, HOSTED)
