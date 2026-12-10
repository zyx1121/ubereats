// The SQLite driver: node:sqlite, which both Node (22.13 and later) and Bun run, behind the
// small part of the bun:sqlite interface this code uses: query(sql).get/all/run and
// transaction(fn). One driver, so the hosted service on Bun and the npm package on Node
// run the same store code.
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite"

// node:sqlite takes positional values, or one object of named ones ($name keys).
type Params = SQLInputValue[]

export class Statement<T, P extends unknown[]> {
  constructor(private st: StatementSync) {}
  /** The first row, or null when there is none (as bun:sqlite answers). */
  get(...p: P): T | null {
    return (this.st.get(...(p as unknown as Params)) as T | undefined) ?? null
  }
  all(...p: P): T[] {
    return this.st.all(...(p as unknown as Params)) as T[]
  }
  run(...p: P): { changes: number } {
    const r = this.st.run(...(p as unknown as Params))
    return { changes: Number(r.changes) }
  }
}

export class Database {
  private db: DatabaseSync
  private cache = new Map<string, StatementSync>()
  constructor(path: string) {
    this.db = new DatabaseSync(path)
  }
  exec(sql: string) {
    this.db.exec(sql)
  }
  query<T = any, P extends unknown[] = any[]>(sql: string): Statement<T, P> {
    let st = this.cache.get(sql)
    if (!st) {
      st = this.db.prepare(sql)
      this.cache.set(sql, st)
    }
    return new Statement<T, P>(st)
  }
  /** Like bun:sqlite: returns a function that runs fn in one transaction. */
  transaction<A extends unknown[]>(fn: (...a: A) => void): (...a: A) => void {
    return (...a: A) => {
      this.db.exec("begin")
      try {
        fn(...a)
        this.db.exec("commit")
      } catch (e) {
        this.db.exec("rollback")
        throw e
      }
    }
  }
  close() {
    this.db.close()
  }
}
