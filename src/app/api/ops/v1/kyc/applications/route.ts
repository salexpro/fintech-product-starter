import { listKycReviewQueueContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { reviewQueue } from '~server/onboarding/review'
import { staffApplicationView } from '~server/onboarding/view'

export const GET = defineRoute(listKycReviewQueueContract)(async ({
  db,
  session,
}) => {
  const queue = await reviewQueue(db, session.user.id)
  return {
    status: 200,
    body: { applications: queue.map(staffApplicationView) },
  }
})
