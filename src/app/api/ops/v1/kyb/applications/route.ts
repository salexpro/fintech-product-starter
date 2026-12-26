import { API_ERROR_CODES } from '~lib/api/problem'
import {
  decodeKybCursor,
  KYB_PAGE_SIZE,
  listBusinessApplications,
} from '~server/business/review'
import { kybApplicationSummaries } from '~server/business/view'
import { listKybApplicationsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'

export const GET = defineRoute(listKybApplicationsContract)(async ({
  auth,
  db,
  query,
  session,
}) => {
  const filter = query.state ?? 'in_review'
  const cursor = query.cursor ? decodeKybCursor(query.cursor, filter) : null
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
  const page = await listBusinessApplications(db, {
    filter,
    id: query.id ?? null,
    cursor,
    limit: query.limit ?? KYB_PAGE_SIZE,
    viewerId: session.user.id,
  })
  return {
    status: 200,
    body: {
      applications: await kybApplicationSummaries(db, auth, page.rows),
      nextCursor: page.nextCursor,
    },
  }
})
