import 'server-only'

import { eq } from 'drizzle-orm'

import {
  capabilitiesFor,
  capabilityFor,
  INELIGIBLE_REASON_COPY,
  type Action,
  type Capabilities,
  type EligibilityFacts,
} from '~domain/eligibility/capabilities'
import { isVerified } from '~domain/customers/customer'
import type { AuthSession } from '~server/auth/adapter'
import type { Customer } from '~server/customers/customers'
import { customerWithAccess } from '~server/customers/require'
import { latestBusinessApplicationOf } from '~server/business/applications'
import { rolesOf } from '~server/authz/roles'
import type { Executor } from '~server/db/client'
import { customers } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'
import { latestApplicationOf } from '~server/onboarding/applications'

/** The part of a session the rules need: who, and whether they have a second factor. */
type Caller = Pick<AuthSession, 'user'>

/**
 * Whether the customer's latest application, the one of their kind, was
 * declined for good. Only asked of a customer who is not verified.
 */
async function declinedForGood(
  db: Executor,
  customer: Customer | null
): Promise<boolean> {
  if (!customer || isVerified(customer)) return false
  const latest =
    customer.kind === 'business'
      ? await latestBusinessApplicationOf(db, customer.id)
      : await latestApplicationOf(db, customer.id)
  return latest?.state === 'rejected' && !latest.retryAllowed
}

const factsOf = (
  customer: Customer | null,
  session: Caller,
  identityDeclined: boolean
): EligibilityFacts => ({
  customer,
  identityDeclined,
  // What the identity provider says about the user. Better Auth sets it
  // once an authenticator has been confirmed.
  secondFactor: session.user.twoFactorEnabled,
})

/**
 * What the signed-in user may do right now, for every action. For the
 * interface, which uses it to explain a disabled button. It is a hint:
 * every write asks requireCapability again.
 */
export async function capabilitiesOf(
  db: Executor,
  session: Caller
): Promise<Capabilities> {
  const customer = await customerWithAccess(db, session.user.id)
  return capabilitiesFor(
    factsOf(customer, session, await declinedForGood(db, customer))
  )
}

/**
 * The guard in front of a write that moves money. It returns the
 * caller's customer record when the action is open to them, and
 * otherwise answers 403 with the reason as the code, such as
 * IDENTITY_NOT_VERIFIED.
 *
 *   const customer = await requireCapability(db, session, 'withdraw')
 *
 * Call it first in the handler, with the route's `db`. In a write
 * route that is the transaction, and the customer row is then locked
 * against change until the write commits: an account that staff
 * restrict at the same moment is either seen as restricted here, or
 * restricted after this write is in. Orders and conversions of the same
 * customer do not wait for each other. A deposit or a withdrawal has the
 * row for itself, since it adds up what the others moved
 * (lockCustomerMoney).
 *
 * A contract whose route calls this lists `ineligibleProblems(action)`
 * among its problems, so the API reference shows the answers.
 *
 * A route behind step-up never gets here without a grant: defineRoute
 * checks step-up before the handler runs. So a caller without a second
 * factor meets the step-up challenge first, and SECOND_FACTOR_REQUIRED
 * is mostly what the interface reads from the capabilities route to
 * say so earlier.
 */
export async function requireCapability(
  db: Executor,
  session: Caller,
  action: Action
): Promise<Customer> {
  const [customer] = await db
    .select()
    .from(customers)
    .where(eq(customers.userId, session.user.id))
    // Shared, it blocks a change to the row and not other readers of it.
    // What asks for room takes it at once in the way it will need it: two
    // that share it first could never both have it (lockCustomerMoney)
    .for(
      action === 'deposit' || action === 'withdraw' ? 'no key update' : 'share'
    )

  // The record alone is not access: the customer role is too. Without
  // it the caller is told this is for customers, as staff are.
  const roles = customer ? await rolesOf(db, session.user.id) : []
  const withAccess = customer && roles.includes('customer') ? customer : null
  const capability = capabilityFor(
    action,
    factsOf(withAccess, session, await declinedForGood(db, withAccess))
  )
  if (!capability.allowed) {
    throw new ApiProblem({
      status: 403,
      code: capability.reason,
      detail: INELIGIBLE_REASON_COPY[capability.reason],
    })
  }
  // Allowed means there is a customer: the first rule refuses without one
  return customer
}
