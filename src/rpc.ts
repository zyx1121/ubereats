// The MCP server: JSON-RPC over stdio, newline-delimited, for a list of tools.
// Shared by the hosted service (mcp.ts) and the npm package (local.ts).
import type { Database } from "./db"

export type Tool = { name: string; description: string; inputSchema: object; run: (db: Database, a: any) => unknown; readOnly: boolean }

export const obj = (properties: Record<string, object>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false })
export const month = { type: "string", pattern: "^\\d{4}(-\\d{2})?$", description: "YYYY-MM or YYYY; leave out for all time" }

export type Server = { name: string; version: string; instructions: string; tools: Tool[] }

export async function handle(db: Database, msg: any, server: Server): Promise<object | null> {
  const id = msg?.id
  const reply = (result: object) => ({ jsonrpc: "2.0", id, result })
  switch (msg?.method) {
    case "initialize":
      return reply({
        protocolVersion: msg.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: server.name, version: server.version },
        instructions: server.instructions,
      })
    case "tools/list":
      return reply({
        tools: server.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: t.readOnly } })),
      })
    case "tools/call": {
      const tool = server.tools.find((t) => t.name === msg.params?.name)
      if (!tool) return { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool ${msg.params?.name}` } }
      try {
        const result = await tool.run(db, msg.params?.arguments ?? {})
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

export async function serve(db: Database, server: Server) {
  let buf = ""
  const decoder = new TextDecoder()
  for await (const chunk of process.stdin) {
    buf += decoder.decode(chunk as Uint8Array, { stream: true })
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
      const out = await handle(db, msg, server)
      if (out) process.stdout.write(`${JSON.stringify(out)}\n`)
    }
  }
}
