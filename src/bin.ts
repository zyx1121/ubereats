// The npm package's command: see local.ts.
import { main } from "./local"

main(process.argv.slice(2)).catch((e) => {
  console.error(`ubereats: ${(e as Error).message}`)
  process.exit(1)
})
