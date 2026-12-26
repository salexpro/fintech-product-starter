import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { requireCapability } from '~server/eligibility'
import { createDepositContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { idempotencyKeyOf } from '~server/idempotency/request'
import {
  createDeposit,
  isTransferClosed,
  transferViews,
} from '~server/transfers'
import { readAmount } from '~server/transfers/request'
import { kickBackgroundWork } from '~server/work'

export const POST = defineRoute(createDepositContract, {
  isResourceClosed: isTransferClosed,
})(async ({ db, session, body, request, requestId, now }) => {
  // A write route always runs in a transaction
  const tx = db as Tx
  const customer = await requireCapability(tx, session, 'deposit')

  const { transfer } = await createDeposit(tx, {
    customerId: customer.id,
    amount: readAmount(body.amount, 'USD'),
    fundingSourceId: body.fundingSourceId,
    actor: { type: 'user', id: session.user.id },
    requestId,
    now,
    idempotencyKey: idempotencyKeyOf(request),
    journey: journeyCallerOf(request),
  })

  // The bank is called by the handler of the event, after the commit.
  // This starts a short run of it once the response has been sent.
  kickBackgroundWork()
  return {
    status: 201,
    body: { transfer: (await transferViews(tx, [transfer]))[0] },
    resource: { type: 'transfer', id: transfer.id },
  }
})
