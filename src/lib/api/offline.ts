import type { Middleware } from 'openapi-fetch'

/** What a person is told when a write was not sent because they are offline. */
export const OFFLINE_MESSAGE = 'You are offline. Nothing was sent.'

/**
 * A write that was not sent, because the browser had no connection.
 * Nothing reached the server, so the person sends it again once they
 * are back, and nothing is queued to go out by itself.
 */
export class OfflineError extends Error {
  override name = 'OfflineError'
  constructor() {
    super(OFFLINE_MESSAGE)
  }
}

export function isOfflineError(error: unknown): error is OfflineError {
  return error instanceof OfflineError
}

/** Whether the browser says it has no connection. Online when unknown. */
export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

const READS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Refuses to send a write while the browser is offline.
 *
 * A write that waits for the connection and goes out by itself later
 * moves money while nobody is looking, perhaps after the person has
 * given up and done it another way. So a write while offline fails at
 * once with OfflineError, and the form shows OFFLINE_MESSAGE. Reads are
 * left alone: the query cache waits for the connection and asks again.
 *
 * writePolicy sets `networkMode: 'always'`, so a mutation reaches this
 * check instead of being paused until the connection returns.
 */
export const offlineWriteMiddleware: Middleware = {
  onRequest({ request }) {
    if (!READS.has(request.method.toUpperCase()) && isOffline()) {
      throw new OfflineError()
    }
    return undefined
  },
}
