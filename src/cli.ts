// ubereats on kilo.
//
//   bun src/cli.ts run [--no-write] [--no-detail] [--no-notify]   collect mail, fill details from Uber, reconcile with finance
//   bun src/cli.ts detail [--since YYYY-MM-DD]                      read Uber's order list now (a person asked)
//   bun src/cli.ts mcp                                              MCP server on stdio
//   bun src/cli.ts status                                           counts and the last runs
//
// `run` is started by satchel after a sync (deploy/kilo), never by a timer. It
// prints counts only; amounts, names and stores stay in the store.
import { connect } from "node:net"
import { collect } from "./collect"
import { detail } from "./detail"
import { serve } from "./mcp"
import { status } from "./query"
import { reconcile } from "./reconcile"
import { logRun, open } from "./store"

const [cmd, ...args] = process.argv.slice(2)
const flag = (name: string) => args.includes(name)
const option = (name: string) => ((i) => (i >= 0 ? args[i + 1] : undefined))(args.indexOf(name))

const SOCKET = process.env.KILO_SOCKET ?? "/run/kilo/kilo.sock"

/** One message to the home conversation through kilod; false when it was not taken. */
function tellHome(text: string) {
  return new Promise<boolean>((resolve) => {
    let data = ""
    const socket = connect(SOCKET)
    const done = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(30_000, () => done(false))
    socket.on("error", () => done(false))
    socket.on("connect", () => socket.write(`${JSON.stringify({ notify_home: text, from: "ubereats" })}\n`))
    socket.on("data", (chunk) => {
      data += chunk
      if (data.includes("\n")) {
        try {
          done(JSON.parse(data.split("\n")[0]).ok === true)
        } catch {
          done(false)
        }
      }
    })
  })
}

async function run() {
  const db = open()
  const out: Record<string, unknown> = {}
  out.collect = await collect(db)
  logRun(db, "collect", out.collect)
  // Uber is read only when this run saved a new Eats receipt: news, not a timer.
  if (!flag("--no-detail") && (out.collect as { eats: number }).eats > 0) {
    try {
      out.detail = detail(db)
    } catch (e) {
      out.detail = { error: (e as Error).message }
    }
    logRun(db, "detail", out.detail)
  }
  try {
    out.reconcile = await reconcile(db, { write: !flag("--no-write") })
  } catch (e) {
    out.reconcile = { error: (e as Error).message }
  }
  logRun(db, "reconcile", out.reconcile)
  // Home hears only what needs a person: a signed-out Safari once per day, and failures.
  const err = (out.detail as { error?: string })?.error
  if (!flag("--no-notify")) {
    const told = db.query<{ n: number }, [string]>("select count(*) as n from runs where step = 'told' and result = ? and at > datetime('now', '-1 day')")
    const say = async (key: string, text: string) => {
      if (told.get(JSON.stringify(key))!.n) return
      if (await tellHome(text)) logRun(db, "told", key)
    }
    if (err === "signed-out") await say("signed-out", "ubereats：workbench 的 Safari 沒登入 ubereats.com，新訂單的品項與團購分帳先標待補。")
    else if (err && err !== "busy") await say(`detail:${err}`, `ubereats：讀 Uber 訂單清單失敗(${err})，新訂單的品項先標待補。`)
    const unreadable = (out.collect as { unreadable: number }).unreadable
    if (unreadable) await say(`unreadable:${new Date().toISOString().slice(0, 13)}`, `ubereats：${unreadable} 封 Uber 信讀不出來，可能是信件模板改了。`)
    const rec = out.reconcile as { error?: string }
    if (rec?.error) await say(`reconcile:${rec.error}`, `ubereats：對 finance 失敗(${rec.error})，下次有新信再試。`)
  }
  console.log(JSON.stringify(out))
}

switch (cmd) {
  case "run":
    await run()
    break
  case "detail": {
    const db = open()
    const r = detail(db, { since: option("--since"), force: true })
    logRun(db, "detail", r)
    console.log(JSON.stringify(r))
    break
  }
  case "mcp":
    await serve(open())
    break
  case "status":
    console.log(JSON.stringify(status(open()), null, 2))
    break
  default:
    console.error("usage: ubereats run | detail [--since YYYY-MM-DD] | mcp | status")
    process.exit(2)
}
