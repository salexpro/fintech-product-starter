/** The fields of a Postgres error the tests assert on. */
export interface PgErrorInfo {
  /** SQLSTATE, such as 23514 for a failed CHECK. */
  code?: string
  constraint?: string
  message: string
}

/**
 * Awaits a promise that should fail in the database and returns the
 * Postgres error behind it. Drizzle wraps driver errors, so this walks
 * the `cause` chain to the one that carries a SQLSTATE.
 */
export async function pgError(attempt: Promise<unknown>): Promise<PgErrorInfo> {
  try {
    await attempt
  } catch (error) {
    let current: unknown = error
    while (current instanceof Error) {
      const candidate = current as Error & {
        code?: unknown
        constraint?: string
      }
      if (typeof candidate.code === 'string') {
        return {
          code: candidate.code,
          constraint: candidate.constraint,
          message: candidate.message,
        }
      }
      current = current.cause
    }
    return { message: error instanceof Error ? error.message : String(error) }
  }
  throw new Error('Expected the query to fail, but it succeeded')
}
