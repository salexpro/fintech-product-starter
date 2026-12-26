import 'server-only'

import { PERSONAS, type Persona } from '~domain/demo/personas'
import {
  TOTP_PERIOD_SECONDS,
  totpCode,
  totpStep,
} from '~server/auth/better-auth/totp'

import { personaTotpSecret } from './credentials'
import { demoMode } from './mode'

/**
 * The demo's stand-in for an authenticator app on a phone. A visitor
 * signed in as a demo person who has one is offered its code by the
 * dialog that asks for it, so they can try a step-up without an app of
 * their own.
 *
 * It works because the personas' secrets are public (credentials.ts).
 * It answers with the code and how long it lasts, never the secret,
 * and only for the person who is signed in.
 */

/**
 * The persona this user is, when that persona has an authenticator
 * app. Null for anyone else: a persona without one, a visitor who
 * started as a new customer, or a user who is not a persona at all.
 */
export function authenticatorPersonaOf(user: {
  id: string
  twoFactorEnabled: boolean
}): Persona | null {
  const persona = PERSONAS.find((candidate) => candidate.id === user.id)
  return persona?.authenticator && user.twoFactorEnabled ? persona : null
}

/**
 * Whether the app shows this user the demo's authenticator: in demo
 * mode, to a demo person who has an authenticator app.
 */
export function showsDemoAuthenticator(user: {
  id: string
  twoFactorEnabled: boolean
}): boolean {
  return demoMode() && authenticatorPersonaOf(user) !== null
}

export interface AuthenticatorReading {
  /** The six digits the app shows. */
  code: string
  /** Whole seconds until the app shows the next code, 1 to `period`. */
  secondsLeft: number
  /** How long each code is shown, in seconds. */
  period: number
}

/** What the persona's app shows at `now`. */
export async function readAuthenticator(
  persona: Persona,
  now: Date
): Promise<AuthenticatorReading> {
  const elapsed = Math.floor(now.getTime() / 1000) % TOTP_PERIOD_SECONDS
  return {
    code: await totpCode(personaTotpSecret(persona), totpStep(now)),
    secondsLeft: TOTP_PERIOD_SECONDS - elapsed,
    period: TOTP_PERIOD_SECONDS,
  }
}
