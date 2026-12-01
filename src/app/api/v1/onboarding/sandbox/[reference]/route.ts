import { and, eq } from 'drizzle-orm'

import { API_ERROR_CODES } from '~lib/api/problem'
import { ONBOARDING_ERROR_CODES } from '~domain/onboarding/errors'
import { requireCustomer } from '~server/customers/require'
import { chooseSandboxOutcomeContract } from '~server/http/contracts'
import { kycApplications } from '~server/db/schema'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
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
  // Due now, so the run the kick starts asks about the pick at once and
  // the page moves on from "finish the check", and not at the next turn
  // of the sweep
  await db
    .update(kycApplications)
    .set({ nextAttemptAt: now })
    .where(
      and(
        eq(kycApplications.id, check.applicationId),
        eq(kycApplications.state, 'hosted_check')
      )
    )
  // The application waits for the result. Keep the work going.
  kickBackgroundWork()
  return { status: 200, body: viewOf(pick.check) }
})
