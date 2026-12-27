/** Thrown by `db()` before `connectDb()`. Kept apart from `db.ts` so callers can test for it without loading the client. */
export class DatabaseNotConnectedError extends Error {
  constructor() {
    super('Database not connected. Call connectDb() first.')
    this.name = 'DatabaseNotConnectedError'
  }
}
