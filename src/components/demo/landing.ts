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
 * On the card of Sam, the persona who has not been through onboarding.
 * The demo keeps the personas as it set them up, so going through
 * onboarding and setting up an authenticator app are tried as a
 * customer of one's own.
 */
export const BEFORE_ONBOARDING_LINE =
  'To go through onboarding or set up an authenticator app, start as a new customer.'

/** On the card that starts a new customer. */
export const NEW_CUSTOMER_LINE =
  'Starts at onboarding, with no identity checked and no authenticator app. Go through onboarding, and set up an app under Security. Gone at the nightly reset.'

/** On the card that starts a business. */
export const NEW_BUSINESS_LINE =
  'Apply for a made-up company, then press Switch person, continue as Riley in this browser and decide it yourself. Gone at the nightly reset.'
