import { API_ERROR_CODES } from '~lib/api/problem'
import { ONBOARDING_ERROR_CODES } from '~domain/onboarding/errors'
import { requireCustomer } from '~server/customers/require'
import type { Tx } from '~server/db/client'
import { chooseSandboxOutcomeContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { queueCheckNow } from '~server/onboarding/sweeper'
import { kycSandbox, type MockKycCheck } from '~server/providers/kyc'
import { kickBackgroundWork } from '~server/work/kick'

const notFound = () =>
  new ApiProblem({
    status: 404,
    code: API_ERROR_CODES.not_found,
    detail: 'There is no such identity check.',
  })

const viewOf = (check: MockKycCheck) => ({
  reference: check.reference,
  phase: check.phase,
  outcome: check.outcome,
  resultAt: check.resultAt?.toISOString() ?? null,
  expiresAt: check.expiresAt.toISOString(),
})

/**
 * The mock provider's hosted check. This is the provider's side, not
 * the app's: the pick is kept in the mock's own store, outside this
 * transaction, as a vendor keeps what a person did on its page. The app
 * learns the result the way it would from a real one, by asking.
 */
export const POST = defineRoute(chooseSandboxOutcomeContract)(async ({
  session,
  params,
  body,
  db,
  audit,
  now,
}) => {
  const customer = await requireCustomer(db, session)
  const sandbox = kycSandbox()
  if (!sandbox) throw notFound()
  // Someone else's check is not there, as far as this caller knows
  const check = await sandbox.read(params.reference, now)
  if (!check || check.customerId !== customer.id) throw notFound()

  const pick = await sandbox.pick(params.reference, body.outcome, now)
  if (!pick.ok) {
    if (pick.reason === 'not_found') throw notFound()
    throw new ApiProblem({
      status: 409,
      code: ONBOARDING_ERROR_CODES.check_not_open,
      detail: 'This check is finished or has closed.',
    })
  }
  await audit({
    action: 'onboarding.sandbox.outcome_chosen',
    entity: { type: 'kyc_application', id: check.applicationId },
    after: { outcome: body.outcome },
  })
  // The question about the pick is queued in this transaction, as the
  // sweeper would queue it, so the run the kick starts asks it at once
  // and the page moves on from "finish the check". A run drains events
  // before it sweeps, so a question left to the sweep would wait for
  // the run after.
  await queueCheckNow(db as Tx, check.applicationId, now)
  kickBackgroundWork()
  return { status: 200, body: viewOf(pick.check) }
})
