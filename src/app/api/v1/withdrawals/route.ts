import type { Tx } from '~server/db/client'
import { journeyCallerOf } from '~server/demo/journeys'
import { requireCapability } from '~server/eligibility'
import { createWithdrawalContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { idempotencyKeyOf } from '~server/idempotency/request'
import {
  createWithdrawal,
  isTransferClosed,
  transferViews,
} from '~server/transfers'
import { readAmount } from '~server/transfers/request'
import { kickBackgroundWork } from '~server/work'

export const POST = defineRoute(createWithdrawalContract, {
  isResourceClosed: isTransferClosed,
})(async ({ db, session, body, request, requestId, now }) => {
  // A write route always runs in a transaction. The step-up grant was
  // spent in it before this handler ran, and comes back if it fails.
  const tx = db as Tx
  const customer = await requireCapability(tx, session, 'withdraw')

  const context = {
    customerId: customer.id,
    actor: { type: 'user', id: session.user.id } as const,
    requestId,
    now,
    idempotencyKey: idempotencyKeyOf(request),
    journey: journeyCallerOf(request),
  }
  // Dollars to a linked bank account, or ACUSD to an address
  const { transfer } = await createWithdrawal(
    tx,
    'destinationId' in body
      ? {
          ...context,
          amount: readAmount(body.amount, 'ACUSD'),
          destinationId: body.destinationId,
        }
      : {
          ...context,
          amount: readAmount(body.amount, 'USD'),
          fundingSourceId: body.fundingSourceId,
        }
  )

  // Screening and the payout run in the handlers of the event, after
  // the commit. The answer says `processing`, never more.
  kickBackgroundWork()
  return {
    status: 201,
    body: { transfer: (await transferViews(tx, [transfer]))[0] },
    resource: { type: 'transfer', id: transfer.id },
  }
})
