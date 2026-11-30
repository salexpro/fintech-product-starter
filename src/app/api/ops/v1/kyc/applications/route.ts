import { listKycReviewQueueContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { reviewQueue } from '~server/onboarding/review'
import { staffApplicationView } from '~server/onboarding/view'

export const GET = defineRoute(listKycReviewQueueContract)(async ({ db }) => {
  const queue = await reviewQueue(db)
  return {
    status: 200,
    body: { applications: queue.map(staffApplicationView) },
  }
})
