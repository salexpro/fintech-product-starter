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
import type { AuthSession } from '~server/auth/adapter'
import type { Customer } from '~server/customers/customers'
import { customerWithAccess } from '~server/customers/require'
import { rolesOf } from '~server/authz/roles'
import type { Executor } from '~server/db/client'
import { customers } from '~server/db/schema'
import { ApiProblem } from '~server/http/problem'

/** The part of a session the rules need: who, and whether they have a second factor. */
type Caller = Pick<AuthSession, 'user'>

const factsOf = (
  customer: Customer | null,
  session: Caller
): EligibilityFacts => ({
  customer,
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
  return capabilitiesFor(factsOf(customer, session))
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
 * restricted after this write is in. Writes of the same customer do
 * not wait for each other.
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
    // Shared: it blocks a change to the row, not other readers of it
    .for('share')

  // The record alone is not access: the customer role is too. Without
  // it the caller is told this is for customers, as staff are.
  const roles = customer ? await rolesOf(db, session.user.id) : []
  const hasAccess = customer && roles.includes('customer')
  const capability = capabilityFor(
    action,
    factsOf(hasAccess ? customer : null, session)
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
