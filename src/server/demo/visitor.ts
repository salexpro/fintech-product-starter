import 'server-only'

import { randomBytes, randomInt } from 'node:crypto'

import {
  DEMO_ERROR_CODES,
  VISITOR_CAP_WINDOW_SECONDS,
  VISITORS_PER_ADDRESS_PER_DAY,
  VISITORS_PER_DAY,
  visitorEmail,
  visitorName,
} from '~domain/demo/visitors'
import type { BetterAuth } from '~server/auth/better-auth/auth'
import { provisionUser } from '~server/auth/better-auth/provision'
import { setRoles } from '~server/authz/roles'
import { withTx, type Db } from '~server/db/client'
import { ApiProblem } from '~server/http/problem'
import { hitRateLimit } from '~server/http/rate-limit'

/**
 * A visitor who starts the demo as a new customer of their own: a user
 * with a made-up name and an address under example.org, the customer
 * role and the customer record it opens, no verified identity and no
 * authenticator app. Nobody knows the password, which is random and
 * kept only as Better Auth's hash. The visitor is signed in once, by
 * the server, and gone at the nightly reset with everything else.
 */
export interface NewVisitor {
  id: string
  name: string
  email: string
  /** For the sign-in that follows, on the server. Never sent anywhere. */
  password: string
}

/** The counts of the caps, in the rate limit table, by UTC day. */
export const visitorCapKeys = {
  all: 'demo.visitors:all',
  address: (address: string) => `demo.visitors:address:${address}`,
}

const rule = (limit: number) => ({
  limit,
  windowSeconds: VISITOR_CAP_WINDOW_SECONDS,
})

/**
 * Makes a new visitor, within the day's caps: a few per address and a
 * total for the demo. The counts, the user, the role and the customer
 * record commit together. A refused request rolls back and counts for
 * nothing.
 *
 * It runs on a transaction of its own, which has to commit before the
 * visitor can sign in: Better Auth reads the user on its own
 * connection.
 */
export function createVisitor(
  db: Db,
  auth: BetterAuth,
  { address, now }: { address: string; now: Date }
): Promise<NewVisitor> {
  return withTx(db, async (tx) => {
    const fromAddress = await hitRateLimit(tx, {
      key: visitorCapKeys.address(address),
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
    const everyone = await hitRateLimit(tx, {
      key: visitorCapKeys.all,
      rule: rule(VISITORS_PER_DAY),
      now,
    })
    if (!everyone.allowed) {
      throw new ApiProblem({
        status: 429,
        code: DEMO_ERROR_CODES.visitors_full,
        detail:
          'The demo has taken as many new customers as it can today. Continue as one of the demo people, or start one tomorrow.',
        retryAfterSeconds: everyone.retryAfterSeconds,
      })
    }

    const tag = randomBytes(8).toString('hex')
    const visitor: NewVisitor = {
      id: `visitor_${tag}`,
      name: visitorName(randomInt(1000, 10_000)),
      email: visitorEmail(tag),
      password: randomBytes(24).toString('base64url'),
    }
    await provisionUser(auth, tx, visitor)
    // Opens the customer record and its ledger account as well
    await setRoles(tx, {
      userId: visitor.id,
      roles: ['customer'],
      grantedBy: 'system',
    })
    return visitor
  })
}
