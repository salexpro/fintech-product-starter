import { API_ERROR_CODES } from '~lib/api/problem'
import { listKycReviewQueueContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import {
  decodeApplicationCursor,
  KYC_PAGE_SIZE,
  listApplications,
} from '~server/onboarding/review'
import { staffApplicationViews } from '~server/onboarding/view'

export const GET = defineRoute(listKycReviewQueueContract)(async ({
  auth,
  db,
  query,
  session,
}) => {
  const filter = query.state ?? 'in_review'
  const cursor = query.cursor
    ? decodeApplicationCursor(query.cursor, filter)
    : null
  if (query.cursor && !cursor) {
    throw new ApiProblem({
      status: 422,
      code: API_ERROR_CODES.validation_failed,
      detail: 'The request is not valid.',
      errors: [
        {
          path: 'cursor',
          message:
            'Not a cursor of this list. Start again from the first page.',
        },
      ],
    })
  }

  const page = await listApplications(db, {
    filter,
    id: query.id ?? null,
    cursor,
    limit: query.limit ?? KYC_PAGE_SIZE,
    viewerId: session.user.id,
  })
  return {
    status: 200,
    body: {
      applications: await staffApplicationViews(db, auth, page.applications),
      nextCursor: page.nextCursor,
    },
  }
})
