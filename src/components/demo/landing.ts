import { can } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'

/**
 * Where someone goes once they have picked who to be on the demo page.
 * Pure, so the page on the server and the buttons in the browser agree.
 */

/** The start of the area a person with these roles works in. */
export function homeFor(roles: readonly Role[]): '/app' | '/ops' {
  return roles.includes('customer') || !can(roles, 'ops:console:access')
    ? '/app'
    : '/ops'
}

/**
 * Back where they were going, when the person they picked can see it,
 * and their home otherwise. `next` is a path the page already checked
 * with safeNextPath, or null.
 */
export function landingFor(
  roles: readonly Role[],
  next: string | null
): string {
  if (next?.startsWith('/ops')) {
    return can(roles, 'ops:console:access') ? next : homeFor(roles)
  }
  if (next?.startsWith('/app')) {
    return roles.includes('customer') ? next : homeFor(roles)
  }
  return homeFor(roles)
}

/** "Jordan" of "Jordan Lee". */
export const firstNameOf = (name: string) => name.split(' ')[0]

/**
 * What the demo page says to a visitor that a page sent there because
 * they were signed out, as after the nightly reset.
 */
export const SIGNED_OUT_LINE =
  'You are signed out. The demo starts fresh every night, so pick someone to carry on.'

/**
 * On the card of a persona customer who has no authenticator app, Sam.
 * The demo keeps the personas as it set them up, so a second factor is
 * set up, and tried, as a customer of one's own.
 */
export const NO_AUTHENTICATOR_LINE =
  'To try setting up an authenticator app, start as a new customer.'

/** On the card that starts a new customer. */
export const NEW_CUSTOMER_LINE =
  'Starts at onboarding, with no identity checked and no authenticator app. This is where to try setting one up, under Security. Gone at the nightly reset.'
