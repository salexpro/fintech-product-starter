import 'server-only'

import { eq, inArray } from 'drizzle-orm'

import { PERSONAS, type Persona } from '~domain/demo/personas'
import { getBetterAuth } from '~server/auth/better-auth/auth'
import { storedTotpSecretIs } from '~server/auth/better-auth/provision'
import type { Executor } from '~server/db/client'
import { authTwoFactor } from '~server/db/schema'

import { personaTotpSecret } from './credentials'

/**
 * Whether this process holds the key the demo database's authenticator
 * secrets were written with.
 *
 * The identity provider encrypts each authenticator secret with
 * AUTH_SECRET. A script run with another secret, and writing the demo
 * people again, would leave them in a form the deployment cannot read:
 * the personas could no longer pass a step-up on the demo until the
 * deployment's own reset wrote them again. So a script reads one back
 * first, and refuses when it cannot.
 */

/**
 * Whether a stored authenticator secret is `expected` under the key in
 * use: AUTH_SECRET, as the identity provider reads it.
 */
export type StoredSecretCheck = (
  stored: string,
  expected: string
) => Promise<boolean>

/** The check of this process's identity provider. */
export const appSecretCheck: StoredSecretCheck = (stored, expected) =>
  storedTotpSecretIs(getBetterAuth(), stored, expected)

const withAuthenticator = PERSONAS.filter((persona) => persona.authenticator)

/**
 * Whether the key in use reads the authenticator secrets the database
 * holds for the demo people: null when it holds none yet, true when one
 * of them comes back as that persona's own secret, false when none
 * does.
 */
export async function personaAuthenticatorsReadable(
  db: Executor,
  check: StoredSecretCheck = appSecretCheck
): Promise<boolean | null> {
  const rows = await db
    .select({ userId: authTwoFactor.userId, secret: authTwoFactor.secret })
    .from(authTwoFactor)
    .where(
      inArray(
        authTwoFactor.userId,
        withAuthenticator.map((persona) => persona.id)
      )
    )
  if (rows.length === 0) return null
  for (const row of rows) {
    const persona = withAuthenticator.find((entry) => entry.id === row.userId)
    if (!persona) continue
    if (await check(row.secret, personaTotpSecret(persona))) return true
  }
  return false
}

/**
 * Whether the key in use reads the stored authenticator of one demo
 * person as their own secret. False when it holds none, or cannot read
 * it, as after AUTH_SECRET was replaced: signing in as them then fails
 * until a reset through the route writes it again.
 */
export async function personaAuthenticatorReadable(
  db: Executor,
  persona: Pick<Persona, 'id' | 'key'>,
  check: StoredSecretCheck = appSecretCheck
): Promise<boolean> {
  const [row] = await db
    .select({ secret: authTwoFactor.secret })
    .from(authTwoFactor)
    .where(eq(authTwoFactor.userId, persona.id))
  return row !== undefined && check(row.secret, personaTotpSecret(persona))
}

/** The demo people's authenticators were written with another key. */
export class AuthenticatorKeyMismatchError extends Error {
  override name = 'AuthenticatorKeyMismatchError'
  constructor() {
    super(
      "The demo people's authenticators in this database were written with another AUTH_SECRET, and this one cannot read them. The scripts are for a database on this machine, with the settings it was set up with. A deployment is reset through its route or the fallback workflow, which use its own secret."
    )
  }
}

/**
 * Throws AuthenticatorKeyMismatchError when the database holds the
 * demo people's authenticators and the key in use cannot read any.
 */
export async function assertPersonaAuthenticatorsReadable(
  db: Executor,
  check: StoredSecretCheck = appSecretCheck
): Promise<void> {
  if ((await personaAuthenticatorsReadable(db, check)) === false) {
    throw new AuthenticatorKeyMismatchError()
  }
}
