import 'server-only'

import { CUSTOMER_ERROR_CODES } from '~domain/customers/customer'
import type { AuthSession } from '~server/auth/adapter'
import type { Executor } from '~server/db/client'
import { ApiProblem } from '~server/http/problem'

import { customerOfUser, type Customer } from './customers'

/**
 * The customer record of the signed-in user, for a route that only
 * makes sense for a customer. A user without one, such as a member of
 * staff, is answered 403 with the code CUSTOMER_REQUIRED.
 *
 * It says nothing about what the customer may do. A closed or
 * unverified customer passes, because reading their own balances and
 * history stays open to them. A route that moves money asks
 * requireCapability instead.
 *
 * A contract whose route calls this lists `customerRequiredProblem`
 * among its problems, so the API reference shows the answer.
 */
export async function requireCustomer(
  db: Executor,
  session: Pick<AuthSession, 'user'>
): Promise<Customer> {
  const customer = await customerOfUser(db, session.user.id)
  if (!customer) {
    throw new ApiProblem({
      status: 403,
      code: CUSTOMER_ERROR_CODES.required,
      detail:
        'This is for customers, and your sign-in has no customer account.',
    })
  }
  return customer
}
