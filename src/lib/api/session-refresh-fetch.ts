/**
 * A fetch that gives a request one more chance after a 401.
 *
 * A session can lapse between two clicks: a token expires, or a cookie
 * is renewed in another tab. Instead of failing the request, this asks
 * the auth provider to refresh the session, and if that works sends
 * the same request once more.
 *
 * - It retries once. A second 401 goes to the caller.
 * - When the refresh says the session is gone, the first 401 goes to
 *   the caller, who sends the person to sign in.
 * - Several requests that fail together share one refresh.
 * - Requests to the auth endpoints are never retried: a wrong password
 *   is not a lapsed session, and retrying there could loop.
 *
 * The retry sends the same headers, so an idempotent write keeps its
 * key and cannot run twice.
 */
export interface SessionRefreshOptions {
  /** Asks the provider for a live session. Resolves false when there is none. */
  refresh: () => Promise<boolean>
  /** Requests that must not be retried. Defaults to the auth endpoints. */
  skip?: (request: Request) => boolean
  fetch?: (input: Request) => Promise<Response>
}

const isAuthEndpoint = (request: Request) =>
  new URL(request.url).pathname.startsWith('/api/auth/')

export function createSessionRefreshFetch({
  refresh,
  skip = isAuthEndpoint,
  fetch: send = (input) => globalThis.fetch(input),
}: SessionRefreshOptions): (input: Request) => Promise<Response> {
  let refreshing: Promise<boolean> | null = null

  const refreshOnce = () => {
    refreshing ??= refresh()
      .catch(() => false)
      .finally(() => {
        refreshing = null
      })
    return refreshing
  }

  return async (input) => {
    if (skip(input)) return send(input)

    // Copied before the first send, which uses up the body
    const again = input.clone()
    const response = await send(input)
    if (response.status !== 401) return response

    if (!(await refreshOnce())) return response
    return send(again)
  }
}
