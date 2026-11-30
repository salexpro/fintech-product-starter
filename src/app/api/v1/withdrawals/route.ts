import type { Tx } from '~server/db/client'
import { requireCapability } from '~server/eligibility'
import { createWithdrawalContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import {
  createWithdrawal,
  isTransferClosed,
  transferView,
} from '~server/transfers'
import { idempotencyKeyOf, readAmount } from '~server/transfers/request'
import { kickBackgroundWork } from '~server/work'

export const POST = defineRoute(createWithdrawalContract, {
  isResourceClosed: isTransferClosed,
})(async ({ db, session, body, request, requestId, now }) => {
  // A write route always runs in a transaction. The step-up grant was
  // spent in it before this handler ran, and comes back if it fails.
  const tx = db as Tx
  const customer = await requireCapability(tx, session, 'withdraw')

  const { transfer } = await createWithdrawal(tx, {
    customerId: customer.id,
    amount: readAmount(body.amount, 'USD'),
    fundingSourceId: body.fundingSourceId,
    actor: { type: 'user', id: session.user.id },
    requestId,
    now,
    idempotencyKey: idempotencyKeyOf(request),
  })

  // Screening and the payout run in the handlers of the event, after
  // the commit. The answer says `processing`, never more.
  kickBackgroundWork()
  return {
    status: 201,
    body: { transfer: transferView(transfer) },
    resource: { type: 'transfer', id: transfer.id },
  }
})
