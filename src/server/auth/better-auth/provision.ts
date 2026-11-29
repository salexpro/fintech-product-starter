import 'server-only'

import { symmetricDecrypt, symmetricEncrypt } from 'better-auth/crypto'
import { and, eq } from 'drizzle-orm'

import type { Executor } from '~server/db/client'
import { authAccount, authTwoFactor, authUser } from '~server/db/schema'

import type { AuthUser } from '../adapter'
import type { BetterAuth } from './auth'

/** The provider id Better Auth gives email and password accounts. */
const CREDENTIAL_PROVIDER = 'credential'

export interface ProvisionUserInput {
  /** A fixed id, so provisioning the same user again updates it. */
  id: string
  email: string
  name: string
  password: string
  /**
   * Gives the user a confirmed authenticator with this secret. Left
   * out, the user's second factor is not touched.
   */
  totpSecret?: string
}

/**
 * Creates a user who can sign in, or brings an existing one in line with
 * the input. For the seed and the tests: real users come in through
 * Better Auth's own endpoints.
 *
 * Safe to run again. A password or secret that already matches is left
 * as it is, so a second run writes nothing new.
 */
export async function provisionUser(
  auth: BetterAuth,
  db: Executor,
  input: ProvisionUserInput
): Promise<AuthUser> {
  const context = await auth.$context
  const email = input.email.toLowerCase()

  const [user] = await db
    .insert(authUser)
    .values({ id: input.id, email, name: input.name, emailVerified: true })
    .onConflictDoUpdate({
      target: authUser.id,
      set: { email, name: input.name, updatedAt: new Date() },
    })
    .returning()

  const [account] = await db
    .select()
    .from(authAccount)
    .where(
      and(
        eq(authAccount.userId, user.id),
        eq(authAccount.providerId, CREDENTIAL_PROVIDER)
      )
    )
    .limit(1)
  const passwordMatches =
    account?.password != null &&
    (await context.password.verify({
      hash: account.password,
      password: input.password,
    }))
  if (!passwordMatches) {
    const password = await context.password.hash(input.password)
    if (account) {
      await db
        .update(authAccount)
        .set({ password, updatedAt: new Date() })
        .where(eq(authAccount.id, account.id))
    } else {
      await db.insert(authAccount).values({
        id: `${user.id}:${CREDENTIAL_PROVIDER}`,
        accountId: user.id,
        providerId: CREDENTIAL_PROVIDER,
        userId: user.id,
        password,
      })
    }
  }

  let twoFactorEnabled = user.twoFactorEnabled
  if (input.totpSecret !== undefined) {
    const key = context.secretConfig
    const [existing] = await db
      .select()
      .from(authTwoFactor)
      .where(eq(authTwoFactor.userId, user.id))
      .limit(1)
    const secretMatches =
      existing?.verified === true &&
      (await symmetricDecrypt({ key, data: existing.secret }).catch(
        () => null
      )) === input.totpSecret
    if (!secretMatches) {
      const values = {
        secret: await symmetricEncrypt({ key, data: input.totpSecret }),
        // No backup codes: the list is there, and it is empty
        backupCodes: await symmetricEncrypt({ key, data: '[]' }),
        verified: true,
        failedVerificationCount: 0,
        lockedUntil: null,
      }
      if (existing) {
        await db
          .update(authTwoFactor)
          .set(values)
          .where(eq(authTwoFactor.id, existing.id))
      } else {
        await db
          .insert(authTwoFactor)
          .values({ id: `${user.id}:totp`, userId: user.id, ...values })
      }
    }
    if (!twoFactorEnabled) {
      await db
        .update(authUser)
        .set({ twoFactorEnabled: true })
        .where(eq(authUser.id, user.id))
      twoFactorEnabled = true
    }
  }

  return { id: user.id, email: user.email, name: user.name, twoFactorEnabled }
}
