import 'server-only'

import type { BetterAuthPlugin } from 'better-auth'
import { createAuthMiddleware } from 'better-auth/api'
import { deleteSessionCookie } from 'better-auth/cookies'
import { and, eq, gt } from 'drizzle-orm'

import { RECOVERY_ERROR_CODES } from '~domain/recovery/recovery'
import type { Db } from '~server/db/client'
import { accountRecoveries, authUser } from '~server/db/schema'
import { getRouteRuntime } from '~server/http/runtime'

import { endHalfSessions } from './recovered-session'

/**
 * Refuses a sign-in that a recovery has overtaken.
 *
 * A recovery ends every session of a person. But a sign-in takes a moment:
 * the library reads the password, checks it for a tenth of a second, and
 * then writes the session. When a new password is set in between, the old
 * one has just been found right, and the session it opens is written after
 * all others have ended. A thief who tries in a loop would be let in by the
 * very step that was meant to keep them out.
 *
 * So each sign-in notes which recoveries there are when it begins, and looks
 * again once its session is written. One more for this person, and the
 * session ends before anybody hears of it. Nothing slips past the second
 * look: a recovery holds the person's row while it runs, so a session is
 * written either before the others end, and ends with them, or after the
 * recovery is there for all to see (lock in recovery-auth.ts).
 *
 * Where there is a second factor, its plugin then puts a sign-in that waits
 * for a code in the place of the session. That row waits for nobody. So
 * there is a last look after it, which first waits for whoever holds the
 * person: a recovery from before has committed then and is seen, and one from
 * after finds the row and ends it.
 */
const SIGN_INS: readonly string[] = [
  '/sign-in/email',
  '/two-factor/verify-totp',
  '/passkey/verify-authentication',
]

/** Longer than any sign-in or recovery takes, and than clocks are apart. */
const LOOK_BACK_MS = 10 * 60_000

const isSignIn = ({ path }: { path?: string }) =>
  path !== undefined && SIGN_INS.includes(path)

/** A sign-in under way: what there was when it began, and whose it is. */
interface Begun {
  since: Date
  seen: Set<string>
  /** Known once the password, the code or the passkey was right. */
  userId?: string
}

const tooLate = () =>
  Response.json(
    {
      code: RECOVERY_ERROR_CODES.sign_in_again,
      message: 'Somebody just got back into this account.',
    },
    { status: 401 }
  )

export function refuseLateSignIns({ db }: { db: Db }): {
  /** Goes before the second factor, which goes on with the session it finds. */
  sessions: BetterAuthPlugin
  /** Goes after it, for the sign-in that waits for its code. */
  waiting: BetterAuthPlugin
} {
  const begun = new WeakMap<object, Begun>()

  const recoveries = (since: Date, userId?: string) =>
    db
      .select({ id: accountRecoveries.id })
      .from(accountRecoveries)
      .where(
        and(
          gt(accountRecoveries.at, since),
          userId === undefined
            ? undefined
            : eq(accountRecoveries.userId, userId)
        )
      )
  const isOvertaken = async ({ since, seen }: Begun, userId: string) =>
    (await recoveries(since, userId)).some(({ id }) => !seen.has(id))

  return {
    sessions: {
      id: 'refuse-late-sign-ins',
      hooks: {
        before: [
          {
            matcher: isSignIn,
            handler: createAuthMiddleware(async (ctx) => {
              const now = getRouteRuntime().now()
              const since = new Date(now.getTime() - LOOK_BACK_MS)
              // Of everybody: who is signing in is not known yet
              const ids = (await recoveries(since)).map(({ id }) => id)
              begun.set(ctx.context, { since, seen: new Set(ids) })
            }),
          },
        ],
        after: [
          {
            matcher: isSignIn,
            handler: createAuthMiddleware(async (ctx) => {
              const opened = ctx.context.newSession
              const start = begun.get(ctx.context)
              if (!opened || !start) return
              if (!(await isOvertaken(start, opened.user.id))) {
                start.userId = opened.user.id
                return
              }
              await ctx.context.internalAdapter.deleteSession(
                opened.session.token
              )
              deleteSessionCookie(ctx)
              // Before the plugins after this one, which would go on with it
              ctx.context.setNewSession(null)
              return tooLate()
            }),
          },
        ],
      },
    },
    waiting: {
      id: 'refuse-late-waiting-sign-ins',
      hooks: {
        after: [
          {
            matcher: isSignIn,
            handler: createAuthMiddleware(async (ctx) => {
              const start = begun.get(ctx.context)
              // With a session still there nothing waits: it had its look
              if (!start?.userId || ctx.context.newSession) return
              const { userId } = start
              await db
                .select({ id: authUser.id })
                .from(authUser)
                .where(eq(authUser.id, userId))
                .for('key share')
              if (!(await isOvertaken(start, userId))) return
              await endHalfSessions(db, userId)
              return tooLate()
            }),
          },
        ],
      },
    },
  }
}
