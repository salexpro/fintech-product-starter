import { APPLICATION_AGGREGATE } from '~domain/onboarding/application'
import { API_ERROR_CODES } from '~lib/api/problem'
import { getKycApplicationContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import { applicationWithUser } from '~server/onboarding/review'
import { staffApplicationView, staffTimeline } from '~server/onboarding/view'
import { timelineOf } from '~server/transitions'

export const GET = defineRoute(getKycApplicationContract)(async ({
  params,
  db,
}) => {
  const found = await applicationWithUser(db, params.applicationId)
  if (!found) {
    throw new ApiProblem({
      status: 404,
      code: API_ERROR_CODES.not_found,
      detail: 'There is no application with this id.',
    })
  }
  const transitions = await timelineOf(
    db,
    APPLICATION_AGGREGATE,
    found.application.id
  )
  return {
    status: 200,
    body: {
      application: staffApplicationView(found),
      timeline: staffTimeline(transitions),
    },
  }
})
