import { SCREENING_REVIEW_LIMITS } from '~domain/compliance/rules'
import type { ScreeningRequest } from '~domain/compliance/screening'
import { findHold, type ScreeningHold } from '~server/compliance/holds'
import { screen } from '~server/compliance/screening'
import { withTx } from '~server/db/client'

import { createTestCustomer } from './test-customer'
import type { TestDb } from './test-db'

export interface TestHoldOptions {
  /** The customer the hold is about. A new one by default. */
  customerId?: string
  /** Changes to the request that is screened. */
  request?: Partial<Omit<ScreeningRequest, 'customerId'>>
}

/**
 * An open hold, opened the way the app opens one: through `screen`,
 * with a withdrawal over the review limit. The provider is asked as
 * for every movement, and the mock clears this one, so the limit is the
 * reason. The mock keeps its check in the database the route runtime
 * points at: call setRouteRuntime first.
 *
 * The subject is a transfer with a random id. No transfers table is
 * needed: a hold keeps its own copy of what it holds.
 */
export async function openTestHold(
  t: TestDb,
  options: TestHoldOptions = {}
): Promise<ScreeningHold> {
  const customerId = options.customerId ?? (await createTestCustomer(t)).id
  const request: ScreeningRequest = {
    subject: { type: 'transfer', id: crypto.randomUUID() },
    customerId,
    direction: 'out',
    asset: 'USD',
    amount: SCREENING_REVIEW_LIMITS.USD + 2_500_00n,
    counterparty: { kind: 'bank_account', reference: '9900004321' },
    ...options.request,
  }
  const decision = await withTx(t.db, (tx) =>
    screen(tx, request, { actor: { type: 'system' } })
  )
  if (decision.outcome !== 'hold') {
    throw new Error('The request was cleared, so there is no hold to return')
  }
  const hold = await findHold(t.db, decision.holdId)
  if (!hold) throw new Error('The hold could not be read back')
  return hold
}
