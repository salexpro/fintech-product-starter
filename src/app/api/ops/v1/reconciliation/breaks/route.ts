import { API_ERROR_CODES } from '~lib/api/problem'
import { listReconBreaksContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import {
  BREAK_PAGE_SIZE,
  decodeBreakCursor,
  listBreaks,
  openBreaksTotal,
} from '~server/reconciliation/ops-read'

export const GET = defineRoute(listReconBreaksContract)(async ({
  db,
  query,
  session,
}) => {
  const cursor = query.cursor
    ? decodeBreakCursor(query.cursor, query.state)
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
  return {
    status: 200,
    body: {
      ...(await listBreaks(db, {
        state: query.state,
        type: query.type,
        cursor,
        limit: query.limit ?? BREAK_PAGE_SIZE,
        viewerId: session.user.id,
      })),
      open: await openBreaksTotal(db, session.user.id),
    },
  }
})
