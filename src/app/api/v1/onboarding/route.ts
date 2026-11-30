import { isBackgroundApplication } from '~domain/onboarding/application'
import { requireCustomer } from '~server/customers/require'
import { getOnboardingContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { onboardingViewOf } from '~server/onboarding/view'
import { kickBackgroundWork } from '~server/work/kick'

export const GET = defineRoute(getOnboardingContract)(async ({
  session,
  db,
}) => {
  const customer = await requireCustomer(db, session)
  const view = await onboardingViewOf(db, customer)
  // The page asks every few seconds while background work has the next
  // step, and each ask keeps that work moving (ADR 0007)
  if (view.application && isBackgroundApplication(view.application.state)) {
    kickBackgroundWork()
  }
  return { status: 200, body: view }
})
