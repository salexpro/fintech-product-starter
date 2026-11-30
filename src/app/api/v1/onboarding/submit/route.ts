import { toAnswers } from '~domain/onboarding/answers'
import { requireCustomer } from '~server/customers/require'
import type { Tx } from '~server/db/client'
import { submitOnboardingContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { applicationById } from '~server/onboarding/applications'
import { submitApplication } from '~server/onboarding/customer'
import { onboardingViewOf } from '~server/onboarding/view'
import { kickBackgroundWork } from '~server/work/kick'

export const POST = defineRoute(submitOnboardingContract, {
  // A replay after the application was declined or ran out of time
  // must not answer "being checked" again
  isResourceClosed: async (tx, applicationId) => {
    const application = await applicationById(tx, applicationId)
    return application?.state === 'rejected' || application?.state === 'expired'
  },
})(async ({ session, body, db, audit, requestId, now }) => {
  // A write route always runs in a transaction
  const tx = db as Tx
  const customer = await requireCustomer(tx, session)
  const application = await submitApplication(tx, {
    customer,
    answers: toAnswers(body),
    actor: { type: 'user', id: session.user.id },
    audit,
    requestId,
    now,
  })
  // The event opens the provider's check once this has committed
  kickBackgroundWork()
  return {
    status: 200,
    body: await onboardingViewOf(tx, customer),
    resource: { type: 'kyc_application', id: application.id },
  }
})
