import 'server-only'

import { symmetricDecrypt } from 'better-auth/crypto'
import { and, asc, eq, inArray, ne } from 'drizzle-orm'

import type { Db, Executor } from '~server/db/client'
import { authSession, authTwoFactor, authUser } from '~server/db/schema'

import type { AuthAdapter, AuthUser } from '../adapter'
import type { BetterAuth } from './auth'
import { decodeStoredSecret, matchTotp } from './totp'

const userColumns = {
  id: authUser.id,
  email: authUser.email,
  name: authUser.name,
  twoFactorEnabled: authUser.twoFactorEnabled,
}

/**
 * The AuthAdapter over Better Auth.
 *
 * Sessions come from Better Auth. Step-up codes are checked here, by
 * the app, against the authenticator secret Better Auth stores. Its own
 * verify endpoint is built for sign-in and enrolment: called inside a
 * session it can finish an enrolment and replace the session, it skips
 * the lockout, it accepts the same code again, and it answers with the
 * session token. None of that belongs in a "is this code right" check.
 * The finding is written up in docs/adr/0008. The app now refuses that
 * endpoint inside the session of an enrolled user (served-endpoints.ts).
 */
export function createBetterAuthAdapter({
  auth,
  db,
}: {
  auth: BetterAuth
  db: Db
}): AuthAdapter {
  /** The user's confirmed authenticator secret, still encrypted. */
  async function storedTotpSecret(userId: string): Promise<string | null> {
    const [row] = await db
      .select({ secret: authTwoFactor.secret })
      .from(authTwoFactor)
      .innerJoin(authUser, eq(authUser.id, authTwoFactor.userId))
      .where(
        and(
          eq(authTwoFactor.userId, userId),
          // An enrolment that was started but never confirmed does not
          // count: nobody has shown they hold that secret.
          eq(authTwoFactor.verified, true),
          eq(authUser.twoFactorEnabled, true)
        )
      )
      .limit(1)
    return row?.secret ?? null
  }

  return {
    provider: 'better-auth',

    async getSession(headers) {
      const found = await auth.api.getSession({ headers })
      if (!found) return null
      return {
        id: found.session.id,
        expiresAt: found.session.expiresAt,
        user: {
          id: found.user.id,
          email: found.user.email,
          name: found.user.name,
          twoFactorEnabled: Boolean(found.user.twoFactorEnabled),
        },
      }
    },

    // Every Better Auth session here starts at the sign-in form. An API
    // key credential arrives with the partner API.
    credentialKind: () => 'session',

    stepUp: {
      async methods(session) {
        return (await storedTotpSecret(session.user.id)) ? ['totp'] : []
      },

      async verify(session, proof, { now }) {
        if (proof.method !== 'totp') {
          return { ok: false, reason: 'method_not_supported' }
        }
        const encrypted = await storedTotpSecret(session.user.id)
        if (!encrypted) return { ok: false, reason: 'not_enrolled' }

        const { secretConfig } = await auth.$context
        const secret = decodeStoredSecret(
          await symmetricDecrypt({ key: secretConfig, data: encrypted })
        )
        const step = await matchTotp(secret, proof.code, now)
        if (step === null) return { ok: false, reason: 'invalid_proof' }

        return {
          ok: true,
          evidence: {
            method: 'totp',
            verifiedAt: now,
            // The time step, so the same code cannot make a second grant
            reference: `totp:${step}`,
          },
        }
      },
    },

    sessions: {
      // Sessions are rows, and nothing caches them, so deleting the rows
      // ends them at once. It runs on the caller's transaction, next to
      // the audit row.
      async revokeOthers(executor, session) {
        const ended = await executor
          .delete(authSession)
          .where(
            and(
              eq(authSession.userId, session.user.id),
              ne(authSession.id, session.id)
            )
          )
          .returning({ id: authSession.id })
        return ended.length
      },
    },

    users: {
      async find(executor: Executor, id: string): Promise<AuthUser | null> {
        const [user] = await executor
          .select(userColumns)
          .from(authUser)
          .where(eq(authUser.id, id))
          .limit(1)
        return user ?? null
      },

      async findMany(executor, ids) {
        const unique = [...new Set(ids)]
        if (unique.length === 0) return []
        return executor
          .select(userColumns)
          .from(authUser)
          .where(inArray(authUser.id, unique))
      },

      list(executor, { limit = 100, offset = 0 } = {}) {
        return executor
          .select(userColumns)
          .from(authUser)
          .orderBy(asc(authUser.name), asc(authUser.id))
          .limit(Math.min(Math.max(limit, 1), 200))
          .offset(Math.max(offset, 0))
      },
    },
  }
}
