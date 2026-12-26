// Where sign-in sends people, without a word about the provider. The
// proxy imports this, so it must stay free of anything heavy.

/** Where a signed-in customer lands. */
export const AFTER_SIGN_IN = '/app'
export const SIGN_IN_PATH = '/sign-in'
/** Where somebody asks for a link to a new password, and where it leads. */
export const FORGOT_PASSWORD_PATH = '/forgot-password'
export const NEW_PASSWORD_PATH = '/new-password'
/**
 * Where a signed-out visitor goes instead in demo mode: the page that
 * signs them in as a demo person (src/app/(demo)/demo).
 */
export const DEMO_PATH = '/demo'

/**
 * Where to go after signing in. Only a path inside the product or the
 * ops console is accepted: an address from the query string must never
 * send a person who just typed their password to another site.
 */
export function safeNextPath(next: string | null | undefined): string {
  if (!next) return AFTER_SIGN_IN
  if (!/^\/(app|ops)(\/[A-Za-z0-9\-._~/]*)?$/.test(next)) return AFTER_SIGN_IN
  if (next.includes('//') || next.includes('..')) return AFTER_SIGN_IN
  return next
}
