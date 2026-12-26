import { PERSONAS } from './personas'

// Kept apart from limits.ts, which the browser loads for its codes:
// this one reads the personas, and their addresses stay out of the
// browser (scripts/check-build.mjs).

/**
 * Whether a user is one of the demo people. Every visitor who picks one
 * signs in as that same user, so what makes the person (their roles,
 * their sign-in, what the demo world gave them) cannot be changed in
 * the demo. A visitor who starts as a new customer is not a persona.
 */
export function isDemoPersonaId(userId: string): boolean {
  return PERSONAS.some((persona) => persona.id === userId)
}

/**
 * The one demo person whose account a visitor may freeze and let go on. The
 * demo world freezes it, so there is a frozen account to find, and to see
 * from the customer's side (src/server/demo/world/build.ts).
 */
export const FREEZABLE_PERSONA_ID = 'persona_casey_wells'

/** Why a change to a demo person is refused, for each kind of change. */
export const DEMO_PERSON_FIXED_COPY = {
  roles:
    'The demo people are shared by every visitor, so their roles cannot change here. Try it on someone who started as a new customer.',
  worldRoles:
    'The customers of the demo world are shared by every visitor, so their roles cannot change here. Try it on someone who started as a new customer.',
  customerRole:
    'In the demo a customer keeps the customer role, so their records stay theirs for the next visitor. You can add a staff role to someone who started as a new customer.',
  sessions:
    'Other visitors are signed in as this demo person too, so signing out the other sessions is off in the demo.',
  address:
    'This address came with the demo, and the next visitor needs it too. You can remove an address you added yourself.',
  signIn:
    'The demo people are shared by every visitor, so their sign-in cannot change here. To try setting up an authenticator, start as a new customer.',
  backupCodes:
    'The demo people are shared by every visitor, so none of them has backup codes. To get some, start as a new customer and set up an authenticator.',
  passkeys:
    'The demo people are shared by every visitor, so none of them has a passkey. To add one of your own, start as a new customer.',
  freeze:
    'Every visitor shares the people of the demo, so this account cannot be frozen here. Try it on Casey Wells, who is there for that.',
  onboarding:
    'The demo people are shared by every visitor, so what was checked about them stays as it is. To go through onboarding, start as a new customer.',
} as const
