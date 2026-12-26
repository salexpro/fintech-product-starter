import 'server-only'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The origin of a request that was sent to this machine, such as
 * http://localhost:3001. Empty for any other host.
 *
 * In development the app often runs on another port than the configured
 * site URL: Next.js moves to 3001 when 3000 is taken. Better Auth only
 * accepts requests from origins it trusts, so sign-in there would fail
 * with no hint why. Trusting the local address a request was sent to
 * says "the page and the server are the same local app" and nothing
 * wider: a page on any other origin is still refused.
 */
export function localOriginOf(
  request: Pick<Request, 'url'> | undefined
): string[] {
  if (!request) return []
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return []
  }
  return LOCAL_HOSTS.has(url.hostname) ? [url.origin] : []
}
