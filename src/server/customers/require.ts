import 'server-only'

import { CUSTOMER_ERROR_CODES } from '~domain/customers/customer'
import type { AuthSession } from '~server/auth/adapter'
import { rolesOf } from '~server/authz/roles'
import type { Executor } from '~server/db/client'
import { ApiProblem } from '~server/http/problem'

import { customerOfUser, type Customer } from './customers'

/**
 * The customer record of a user who may use it, or null. Access needs
 * both the record and the `customer` role. Ops take the role away to
 * stop a person using their account, and the record, its ledger
 * account and its balances stay, so nothing is lost and access returns
 * if the role is given back.
 */
export async function customerWithAccess(
  db: Executor,
  userId: string
): Promise<Customer | null> {
  const customer = await customerOfUser(db, userId)
  if (!customer) return null
  const roles = await rolesOf(db, userId)
  return roles.includes('customer') ? customer : null
}

/**
 * The customer record of the signed-in user, for a route that only
 * makes sense for a customer. A user without one, such as a member of
 * staff, or one whose `customer` role was taken away, is answered 403
 * with the code CUSTOMER_REQUIRED.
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
  const customer = await customerWithAccess(db, session.user.id)
  if (!customer) {
    throw new ApiProblem({
      status: 403,
      code: CUSTOMER_ERROR_CODES.required,
      detail:
        'This is for customers, and your sign-in has no access to a customer account.',
    })
  }
  return customer
}
