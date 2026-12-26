import 'server-only'

import { betterAuth, type BetterAuthPlugin } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createAuthEndpoint } from 'better-auth/api'
import { setSessionCookie } from 'better-auth/cookies'
import { and, eq, gt } from 'drizzle-orm'
import { z } from 'zod'

import { NEW_APP_MINUTES } from '~domain/recovery/recovery'
import type { Executor, Tx } from '~server/db/client'
import {
  authAccount,
  authRecoveredSession,
  authSession,
  authUser,
  authVerification,
} from '~server/db/schema'

import type { NewSession } from '../recovery-auth'
import type { BetterAuth } from './auth'

/**
 * Signing somebody in who got back into their account, with everything that
 * goes with it in one transaction: the code is spent, the hold is written,
 * the old sessions end and the new one begins, or none of it.
 *
 * Better Auth makes the session and signs its cookie, through its own
 * functions, on an instance that writes through the caller's transaction.
 * The two endpoints exist on that instance alone, and are never served over
 * HTTP (SERVER_ONLY). One of them makes a session for anybody it is told.
 */

/** The cookie of a sign-in that waits for its code. The plugin's name for it. */
const WAITING_COOKIE = 'two_factor'

function afterRecovery() {
  return {
    id: 'after-recovery',
    endpoints: {
      readWaitingSignIn: createAuthEndpoint(
        '/after-recovery/waiting',
        {
          method: 'GET',
          requireHeaders: true,
          metadata: { SERVER_ONLY: true },
        },
        async (ctx) => {
          const cookie = ctx.context.createAuthCookie(WAITING_COOKIE)
          const id = await ctx.getSignedCookie(cookie.name, ctx.context.secret)
          return { id: id || null }
        }
      ),
      openSession: createAuthEndpoint(
        '/after-recovery/session',
        {
          method: 'POST',
          requireHeaders: true,
          body: z.object({ userId: z.string().min(1) }),
          metadata: { SERVER_ONLY: true },
        },
        async (ctx) => {
          const user = await ctx.context.internalAdapter.findUserById(
            ctx.body.userId
          )
          if (!user) throw new APIError('NOT_FOUND')
          const session = await ctx.context.internalAdapter.createSession(
            user.id
          )
          await setSessionCookie(ctx, { session, user })
          return ctx.json({ id: session.id })
        }
      ),
    },
  } satisfies BetterAuthPlugin
}

const on = (auth: BetterAuth, db: Executor) =>
  betterAuth({
    appName: auth.options.appName,
    baseURL: auth.options.baseURL,
    basePath: auth.options.basePath,
    secret: auth.options.secret,
    session: auth.options.session,
    advanced: auth.options.advanced,
    // What it warns of when it starts, the instance of the app has said
    logger: { ...auth.options.logger, level: 'error' },
    telemetry: auth.options.telemetry,
    // The routes that call it have limits of their own
    rateLimit: { enabled: false },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        user: authUser,
        session: authSession,
        account: authAccount,
        verification: authVerification,
      },
    }),
    plugins: [afterRecovery()],
  })

const waitsFor = (id: string, now: Date) =>
  and(eq(authVerification.identifier, id), gt(authVerification.expiresAt, now))

/**
 * Who gave the right password and is asked for a code now, by the cookie of
 * that sign-in. Null when there is none, or when it is over.
 */
export async function findWaitingSignIn(
  auth: BetterAuth,
  db: Executor,
  headers: Headers,
  now: Date
): Promise<{ id: string; userId: string } | null> {
  const { id } = await on(auth, db).api.readWaitingSignIn({ headers })
  if (!id) return null
  const [waiting] = await db
    .select({ userId: authVerification.value })
    .from(authVerification)
    .where(waitsFor(id, now))
  return waiting ? { id, ...waiting } : null
}

/**
 * Uses a waiting sign-in up, so one password ends in one session, also when
 * two codes come with it at the same moment. When the caller refuses the
 * code, its transaction is rolled back, and the person can try another one.
 *
 * The caller holds the person: another recovery ends every sign-in that
 * waits, and one that held this row before would keep it waiting
 * (lock in recovery-auth.ts).
 */
export async function spendWaitingSignIn(
  tx: Tx,
  id: string,
  now: Date
): Promise<boolean> {
  const spent = await tx
    .delete(authVerification)
    .where(waitsFor(id, now))
    .returning({ id: authVerification.id })
  return spent.length > 0
}

/**
 * Begins a session for a person who has proven who they are. With
 * `mayChangeAuthenticator` it can set up another authenticator without a
 * code of the old one: for somebody who came in with a backup code.
 */
export async function openRecoveredSession(
  auth: BetterAuth,
  tx: Tx,
  input: {
    userId: string
    headers: Headers
    mayChangeAuthenticator: boolean
    now: Date
  }
): Promise<NewSession> {
  const headers = new Headers()
  for (const name of ['user-agent', 'x-forwarded-for', 'x-real-ip']) {
    const value = input.headers.get(name)
    if (value) headers.set(name, value)
  }
  const made = await on(auth, tx).api.openSession({
    body: { userId: input.userId },
    headers,
    returnHeaders: true,
  })
  const [cookie] = made.headers.getSetCookie()
  if (!cookie) throw new Error('A new session came without its cookie')
  if (input.mayChangeAuthenticator) {
    await tx.insert(authRecoveredSession).values({
      sessionId: made.response.id,
      expiresAt: new Date(input.now.getTime() + NEW_APP_MINUTES * 60_000),
    })
  }
  return { id: made.response.id, cookie }
}

/** The row of a session that may still set up another authenticator. */
export const ofSession = (sessionId: string, now: Date) =>
  and(
    eq(authRecoveredSession.sessionId, sessionId),
    gt(authRecoveredSession.expiresAt, now)
  )

/** Whether a session may set up another authenticator (openRecoveredSession). */
export async function mayChangeAuthenticator(
  db: Executor,
  sessionId: string,
  now: Date
): Promise<boolean> {
  const rows = await db
    .select({ id: authRecoveredSession.sessionId })
    .from(authRecoveredSession)
    .where(ofSession(sessionId, now))
  return rows.length > 0
}

/**
 * Ends what could still become a session of this person without the code or
 * the password of today: a sign-in that waits for its code, and a browser
 * that was told not to be asked for one (`trustDevice`).
 */
export async function endHalfSessions(
  db: Executor,
  userId: string
): Promise<void> {
  await db.delete(authVerification).where(eq(authVerification.value, userId))
}
