import { can } from '~domain/authz/permissions'
import type { Role } from '~domain/authz/roles'
import type { PersonaKey } from '~domain/demo/personas'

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

/** What each person is good for, under their name. */
export const GOOD_FOR: Record<PersonaKey, string> = {
  jordan:
    'A customer with money. Deposit, withdraw, buy shares, convert to digital dollars.',
  sam: 'A customer before the identity check. See what stays closed until then.',
  dana: 'A customer that is a business, checked and approved.',
  casey:
    'A customer whose account was taken over and frozen. To unfreeze it, ask as Morgan and approve as Riley.',
  riley: 'Staff who decide: identity checks, businesses, held payments.',
  morgan:
    'Staff who see it all: stuck payments, differences with the bank, large approvals, roles.',
  avery: 'An auditor, who reads everything and changes nothing.',
}

/** The same for a customer of the visitor's own. */
export const NEW_CUSTOMER_LINE =
  'Go through the identity check yourself, with a made-up name.'

/** And for a business. */
export const NEW_BUSINESS_LINE =
  'Apply for a made-up company, then approve it as Riley.'

/** Under a customer the visitor started before. */
export const OWN_CUSTOMER_LINE =
  'The new customer you started. Nobody else can continue as them.'
export const OWN_BUSINESS_LINE =
  'The new business you started. Nobody else can continue as them.'
