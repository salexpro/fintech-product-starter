import 'server-only'

import { and, countDistinct, eq, gt, lte, ne, or, sql } from 'drizzle-orm'
import { createHash, randomBytes } from 'node:crypto'

import {
  PASSWORD_LINK_MINUTES,
  PASSWORD_LINK_TRIES,
  PASSWORD_LINKS_AT_A_TIME,
  PASSWORD_REQUEST_HOURS,
} from '~domain/recovery/recovery'
import type { Db, Executor, Tx } from '~server/db/client'
import {
  authAccount,
  authPasswordLink,
  authPasswordRequest,
  authUser,
} from '~server/db/schema'

import type { MailRecipient } from '../recovery-auth'
import type { BetterAuth } from './auth'

/**
 * Links to a new password.
 *
 * Better Auth has a password reset, and four things in it do not hold what
 * this app promises (ADR 0027): the link alone sets the password, with no
 * second factor. Links sent before stay good after the password changed. The
 * token is kept as it is unless a setting says otherwise. And an address it
 * knows takes longer to answer, by a write and by the mail.
 */
const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

const PASSWORD_REQUEST_MS = PASSWORD_REQUEST_HOURS * HOUR_MS

/** The provider id Better Auth gives email and password accounts. */
const CREDENTIAL_PROVIDER = 'credential'

const TOKEN_BYTES = 32

/** The token is random, so there is nothing to guess and a plain hash will do. */
const hashOf = (token: string) =>
  createHash('sha256').update(token).digest('hex')

/**
 * Writes down that somebody wants a new password for an address. It looks
 * nobody up: that is for the background work, so a known address and an
 * unknown one are the same two writes here.
 */
export async function askForPassword(
  tx: Tx,
  email: string,
  now: Date
): Promise<{ requestId: string }> {
  const [request] = await tx
    .insert(authPasswordRequest)
    .values({ email: email.toLowerCase(), createdAt: now })
    .returning({ id: authPasswordRequest.id })
  return { requestId: request.id }
}

/**
 * Whom a request is for, or null when nobody has the address, when it is
 * done already, or when it came so long ago that nobody waits for it.
 */
export async function whoAskedForPassword(
  tx: Tx,
  requestId: string,
  now: Date
): Promise<MailRecipient | null> {
  const [person] = await tx
    .select({
      userId: authUser.id,
      email: authUser.email,
      hasSecondFactor: authUser.twoFactorEnabled,
    })
    .from(authPasswordRequest)
    .innerJoin(authUser, eq(authUser.email, authPasswordRequest.email))
    .where(
      and(
        eq(authPasswordRequest.id, requestId),
        gt(
          authPasswordRequest.createdAt,
          new Date(now.getTime() - PASSWORD_REQUEST_MS)
        )
      )
    )
  return person ?? null
}

/** A request is done. The address in it goes, whoever has it. */
export async function endPasswordRequest(
  tx: Tx,
  requestId: string
): Promise<void> {
  await tx
    .delete(authPasswordRequest)
    .where(eq(authPasswordRequest.id, requestId))
}

/**
 * Makes a link for a request of a person, or null when they have enough of
 * them. The token is in the answer and nowhere else.
 *
 * What counts is the links that still work, so a stranger who asks in
 * somebody's name cannot leave them without one for the rest of the hour. A
 * link that a code was tried with counts for the whole hour, and that is what
 * bounds the guesses of somebody who reads the mail: the lock of the sign-in
 * is not asked for here (setNewPassword). The tries of one request count as
 * one: a mail service that is down for a minute must not use them up.
 *
 * It has to be written before the mail goes out, on a connection of its own.
 * The mail may arrive although nobody heard so, and the try is then rolled
 * back: the person has a link in hand that has to work. The next try makes
 * another one, and both do.
 */
export async function makePasswordLink(
  tx: Tx,
  immediateDb: Db,
  { userId, requestId }: { userId: string; requestId: string },
  now: Date
): Promise<{ id: string; token: string } | null> {
  // Two workers at once would both count before either link is there, and
  // each link is five more guesses
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`password_link:${userId}`}, 0))`
  )
  const isGuessedWith = and(
    gt(authPasswordLink.tries, 0),
    gt(authPasswordLink.createdAt, new Date(now.getTime() - HOUR_MS))
  )
  const [{ others }] = await immediateDb
    .select({ others: countDistinct(authPasswordLink.requestId) })
    .from(authPasswordLink)
    .where(
      and(
        eq(authPasswordLink.userId, userId),
        ne(authPasswordLink.requestId, requestId),
        or(isGood(now), isGuessedWith)
      )
    )
  if (others >= PASSWORD_LINKS_AT_A_TIME) return null
  const token = randomBytes(TOKEN_BYTES).toString('base64url')
  const [link] = await immediateDb
    .insert(authPasswordLink)
    .values({
      userId,
      requestId,
      tokenHash: hashOf(token),
      createdAt: now,
      expiresAt: new Date(now.getTime() + PASSWORD_LINK_MINUTES * MINUTE_MS),
    })
    .returning({ id: authPasswordLink.id })
  return { id: link.id, token }
}

const isGood = (now: Date) =>
  and(
    gt(authPasswordLink.expiresAt, now),
    sql`${authPasswordLink.tries} < ${PASSWORD_LINK_TRIES}`
  )

/** Whose link this is, while it is good for something. */
export async function ownerOfPasswordLink(
  db: Executor,
  token: string,
  now: Date
): Promise<string | null> {
  const [link] = await db
    .select({ userId: authPasswordLink.userId })
    .from(authPasswordLink)
    .where(and(eq(authPasswordLink.tokenHash, hashOf(token)), isGood(now)))
  return link?.userId ?? null
}

/**
 * Counts a code that is tried with a link, before anybody looks whether it
 * is right. At once, as countTry does (second-factor.ts). False once the
 * link has had all of its tries.
 */
export async function countLinkTry(
  immediateDb: Db,
  token: string,
  now: Date
): Promise<boolean> {
  const counted = await immediateDb
    .update(authPasswordLink)
    .set({ tries: sql`${authPasswordLink.tries} + 1` })
    .where(and(eq(authPasswordLink.tokenHash, hashOf(token)), isGood(now)))
    .returning({ id: authPasswordLink.id })
  return counted.length > 0
}

/**
 * Uses a link up, and with it every other one of the person. Of two that
 * come with it at the same moment the second waits, and finds nothing. The
 * tries were counted before, so the last of them may still be the right one.
 */
export async function spendPasswordLink(
  tx: Tx,
  token: string,
  now: Date
): Promise<boolean> {
  const [spent] = await tx
    .delete(authPasswordLink)
    .where(
      and(
        eq(authPasswordLink.tokenHash, hashOf(token)),
        gt(authPasswordLink.expiresAt, now)
      )
    )
    .returning({ userId: authPasswordLink.userId })
  if (!spent) return false
  await endPasswordLinks(tx, spent.userId)
  return true
}

/** Ends every link of a person. */
export async function endPasswordLinks(tx: Tx, userId: string): Promise<void> {
  await tx.delete(authPasswordLink).where(eq(authPasswordLink.userId, userId))
}

/** The hash of a new password, as Better Auth checks it at sign-in. */
export async function hashPassword(
  auth: BetterAuth,
  password: string
): Promise<string> {
  const context = await auth.$context
  return context.password.hash(password)
}

/** Sets the password of a person who signs in with one. */
export async function setPassword(
  tx: Tx,
  userId: string,
  hash: string,
  now: Date
): Promise<void> {
  const changed = await tx
    .update(authAccount)
    .set({ password: hash, updatedAt: now })
    .where(
      and(
        eq(authAccount.userId, userId),
        eq(authAccount.providerId, CREDENTIAL_PROVIDER)
      )
    )
    .returning({ id: authAccount.id })
  if (changed.length > 0) return
  await tx.insert(authAccount).values({
    id: `${userId}:${CREDENTIAL_PROVIDER}`,
    accountId: userId,
    providerId: CREDENTIAL_PROVIDER,
    userId,
    password: hash,
  })
}

/**
 * Deletes links and requests nobody can use any more, and returns how many
 * went. The links stay for an hour, since one that a code was tried with
 * counts for as long.
 */
export async function purgePasswordLinks(db: Db, now: Date): Promise<number> {
  const before = (ms: number) => new Date(now.getTime() - ms)
  const links = await db
    .delete(authPasswordLink)
    .where(lte(authPasswordLink.createdAt, before(HOUR_MS)))
  const requests = await db
    .delete(authPasswordRequest)
    .where(lte(authPasswordRequest.createdAt, before(PASSWORD_REQUEST_MS)))
  return (links.rowCount ?? 0) + (requests.rowCount ?? 0)
}
