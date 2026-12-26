/**
 * The rules about passkeys that the server and the browser share. How a
 * passkey is checked is the identity provider's side
 * (src/server/auth/better-auth/passkeys.ts).
 */

/** The longest name a passkey can have. Also a CHECK on `auth_passkey`. */
export const PASSKEY_NAME_MAX = 40

/** The name of a passkey whose provider is not known. */
export const PASSKEY_DEFAULT_NAME = 'Passkey'

/** How many passkeys one person can have. */
export const MAX_PASSKEYS = 10

/** What a stored WebAuthn challenge is for. Also a CHECK on its table. */
export const PASSKEY_CHALLENGE_PURPOSES = ['enrol', 'step_up'] as const
export type PasskeyChallengePurpose =
  (typeof PASSKEY_CHALLENGE_PURPOSES)[number]

/**
 * How long the browser has to answer a challenge. An enrolment lasts
 * longer: it was paid for with a code, and closing the browser's prompt
 * and trying again should not need another one.
 */
export const PASSKEY_CHALLENGE_SECONDS: Record<
  PasskeyChallengePurpose,
  number
> = { enrol: 300, step_up: 120 }

export const PASSKEY_ERROR_CODES = {
  /** The browser's answer did not hold, or its challenge was used or is old. */
  not_verified: 'PASSKEY_NOT_VERIFIED',
  /** This passkey is on an account already. */
  already_added: 'PASSKEY_ALREADY_ADDED',
  /** The person has as many as they can have. */
  limit_reached: 'PASSKEY_LIMIT_REACHED',
  /** Nothing is enrolled while step-up is switched off. */
  enrolment_off: 'PASSKEY_ENROLMENT_OFF',
} as const
