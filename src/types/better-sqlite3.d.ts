// Minimal ambient types for better-sqlite3 (only what src/main/index.ts uses).
// Replace with @types/better-sqlite3 if richer typing is ever needed.
declare module 'better-sqlite3' {
  export interface Statement {
    run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint }
    get(...params: unknown[]): unknown
    all(...params: unknown[]): unknown[]
  }
  export default class Database {
    constructor(path: string, options?: Record<string, unknown>)
    exec(sql: string): void
    prepare(sql: string): Statement
    close(): void
  }
}
