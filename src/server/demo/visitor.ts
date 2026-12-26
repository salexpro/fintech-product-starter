import 'server-only'

import { sql } from 'drizzle-orm'
import { createHmac, randomBytes, randomInt } from 'node:crypto'

import {
  AUTHENTICATOR_SETUPS_PER_VISITOR,
  DEMO_ERROR_CODES,
  VISITOR_CAP_WINDOW_SECONDS,
  VISITORS_PER_ADDRESS_PER_DAY,
  VISITORS_PER_DAY,
  visitorEmail,
  visitorName,
} from '~domain/demo/visitors'
import type { BetterAuth } from '~server/auth/better-auth/auth'
import { provisionUser } from '~server/auth/better-auth/provision'
import { API_ERROR_CODES } from '~lib/api/problem'
import { setRoles } from '~server/authz/roles'
import { customerOfUser } from '~server/customers/customers'
import { withTx, type Db, type Executor } from '~server/db/client'
import { rateLimitBuckets } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { hitRateLimit } from '~server/http/rate-limit'

import { recordJourney } from './journeys'
import { demoMeta } from './meta'
import { VISITOR_ID_PATTERN } from './strangers'

/**
 * A visitor who starts the demo as a new customer of their own: a user
 * with a made-up name and an address under example.org, the customer
 * role and the customer record it opens, no verified identity and no
 * authenticator app. The visitor is signed in by the server, and gone
 * at the nightly reset with everything else.
 */
export interface NewVisitor {
  id: string
  name: string
  email: string
  /** For the sign-in that follows, on the server. Never sent anywhere. */
  password: string
}

/** Whether a user is a visitor who started as a new customer. */
export const isVisitorId = (userId: string) => VISITOR_ID_PATTERN.test(userId)

/**
 * The password of a visitor, worked out from their id with the app's
 * secret. Nobody types it: the server signs the visitor in with it, and
 * gives it again when they set up an authenticator app, which Better
 * Auth only starts with the password. It is never stored, only Better
 * Auth's hash of it, and never sent. Changing the secret changes it,
 * which signs every visitor out, as it signs out everyone else.
 */
export async function visitorPassword(
  auth: BetterAuth,
  visitorId: string
): Promise<string> {
  const { secret } = await auth.$context
  return createHmac('sha256', secret)
    .update(`demo-visitor-password:${visitorId}`)
    .digest('base64url')
}

/**
 * Refuses while the database is not marked as the demo's yet. A visitor
 * is someone who is not a persona, and one of them in the database
 * would stop pnpm demo:seed from marking it, and every reset after.
 */
export async function refuseUntilTheDemoIsSetUp(db: Executor): Promise<void> {
  if (await demoMeta(db)) return
  throw new ApiProblem({
    status: 503,
    code: API_ERROR_CODES.service_unavailable,
    detail: 'The demo is being set up. Try again in a few minutes.',
    retryAfterSeconds: 60,
  })
}

/**
 * The counts of the caps, in the rate limit table, by UTC day. An
 * address is counted by clientAddressKey: an IPv6 address by its /64,
 * so one host moving inside its block is one address.
 */
export const visitorCapKeys = {
  all: 'demo.visitors:all',
  address: (addressKey: string) => `demo.visitors:address:${addressKey}`,
}

const rule = (limit: number) => ({
  limit,
  windowSeconds: VISITOR_CAP_WINDOW_SECONDS,
})

interface NewVisitorInput {
  addressKey: string
  now: Date
  /** From the visitor's browser, which holds the journey they are in. */
  request: Request
}

/**
 * Makes a new visitor, within the day's caps: a few per address and a
 * total for the demo. The counts, the user, the role and the customer
 * record commit together. A refused request rolls back and counts for
 * nothing.
 *
 * The customer belongs to the journey of the browser, as what they do later
 * does. So only this visitor, as staff, can freeze their account.
 *
 * The address's count comes first: its row is shared only by requests
 * from that address. The demo's total comes last, right after the
 * roles, so the one row every visitor waits on is held only for the
 * rest of the transaction, and not while the password is hashed.
 *
 * It runs on a transaction of its own, which has to commit before the
 * visitor can sign in: Better Auth reads the user on its own
 * connection.
 */
export function createVisitor(
  db: Db,
  auth: BetterAuth,
  { addressKey, now, request }: NewVisitorInput
): Promise<NewVisitor> {
  return withTx(db, async (tx) => {
    const fromAddress = await hitRateLimit(tx, {
      key: visitorCapKeys.address(addressKey),
      rule: rule(VISITORS_PER_ADDRESS_PER_DAY),
      now,
    })
    if (!fromAddress.allowed) {
      throw new ApiProblem({
        status: 429,
        code: DEMO_ERROR_CODES.visitor_limit,
        detail: `You have started ${VISITORS_PER_ADDRESS_PER_DAY} new customers today, which is as many as one address can. Continue as one of the demo people, or start another tomorrow.`,
        retryAfterSeconds: fromAddress.retryAfterSeconds,
      })
    }

    const tag = randomBytes(8).toString('hex')
    const id = `visitor_${tag}`
    const visitor: NewVisitor = {
      id,
      name: visitorName(randomInt(1000, 10_000)),
      email: visitorEmail(tag),
      password: await visitorPassword(auth, id),
    }
    await provisionUser(auth, tx, visitor)
    // Opens the customer record and its ledger account as well
    await setRoles(tx, {
      userId: visitor.id,
      roles: ['customer'],
      grantedBy: 'system',
    })
    const customer = await customerOfUser(tx, visitor.id)
    if (customer) {
      await recordJourney(tx, request, { type: 'customer', id: customer.id })
    }

    const everyone = await hitRateLimit(tx, {
      key: visitorCapKeys.all,
      rule: rule(VISITORS_PER_DAY),
      now,
    })
    if (!everyone.allowed) {
      // Rolls the visitor back with everything else
      throw new ApiProblem({
        status: 429,
        code: DEMO_ERROR_CODES.visitors_full,
        detail:
          'The demo has taken as many new customers as it can today. Continue as one of the demo people, or start one tomorrow.',
        retryAfterSeconds: everyone.retryAfterSeconds,
      })
    }
    return visitor
  })
}

export interface AuthenticatorSetupStart {
  /** The otpauth:// address, for the QR code. */
  uri: string
  /** The same secret as text, for typing into an app by hand. */
  manualKey: string
}

/**
 * Counts one start of an authenticator setup for a visitor, in all, and
 * says whether it is within AUTHENTICATOR_SETUPS_PER_VISITOR. The count
 * never starts again for that visitor: they are gone at the nightly
 * reset, and the row with them once it runs out, two days later.
 */
export async function countSetupStart(
  db: Executor,
  visitorId: string,
  now: Date
): Promise<boolean> {
  const [bucket] = await db
    .insert(rateLimitBuckets)
    .values({
      key: `demo.setup:${visitorId}`,
      windowStart: now,
      count: 1,
      expiresAt: new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000),
    })
    .onConflictDoUpdate({
      target: rateLimitBuckets.key,
      set: { count: sql`${rateLimitBuckets.count} + 1` },
    })
    .returning({ count: rateLimitBuckets.count })
  return bucket.count <= AUTHENTICATOR_SETUPS_PER_VISITOR
}

/**
 * Starts setting up an authenticator app for a visitor, through Better
 * Auth's own server API, with the password worked out above. What
 * follows is the normal flow: the visitor adds the secret to their own
 * app and confirms it with a code, which turns it on. A refusal from
 * Better Auth throws SetupRefusedError.
 */
export async function startVisitorAuthenticatorSetup(
  auth: BetterAuth,
  visitorId: string,
  requestHeaders: Headers
): Promise<AuthenticatorSetupStart> {
  const password = await visitorPassword(auth, visitorId)
  let started: unknown
  try {
    started = await auth.api.enableTwoFactor({
      body: { password },
      headers: requestHeaders,
    })
  } catch (error) {
    const status = (error as { statusCode?: unknown } | null)?.statusCode
    if (typeof status === 'number' && status >= 400 && status < 500) {
      throw new SetupRefusedError(status)
    }
    throw error
  }
  const uri = (started as { totpURI?: unknown }).totpURI
  if (typeof uri !== 'string') throw new SetupRefusedError(500)
  return { uri, manualKey: new URL(uri).searchParams.get('secret') ?? '' }
}

/** Better Auth would not start the setup, with this status. */
export class SetupRefusedError extends Error {
  override name = 'SetupRefusedError'

  constructor(public readonly status: number) {
    super(`Setting up an authenticator app was refused with ${status}`)
  }
}
