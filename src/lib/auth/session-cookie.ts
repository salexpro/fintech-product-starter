/**
 * The session cookie, by name. The proxy looks for it to decide whether
 * a visitor is worth sending to the app or to sign-in. That check is a
 * guess from a cookie being present: the server reads and verifies the
 * session on every request that matters.
 */
export const SESSION_COOKIE_PREFIX = 'acme'

/** On HTTPS the cookie carries the __Secure- prefix. */
export const SESSION_COOKIE_NAMES = [
  `__Secure-${SESSION_COOKIE_PREFIX}.session_token`,
  `${SESSION_COOKIE_PREFIX}.session_token`,
] as const

export function hasSessionCookie(cookies: {
  has(name: string): boolean
}): boolean {
  return SESSION_COOKIE_NAMES.some((name) => cookies.has(name))
}
