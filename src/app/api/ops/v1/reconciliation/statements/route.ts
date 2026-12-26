import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { API_ERROR_CODES } from '~lib/api/problem'
import { listReconStatementsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ApiProblem } from '~server/http/problem'
import {
  decodeStatementCursor,
  listStatements,
  STATEMENT_PAGE_SIZE,
} from '~server/reconciliation/ops-read'

export const GET = defineRoute(listReconStatementsContract)(async ({
  db,
  now,
  query,
  session,
}) => {
  const cursor = query.cursor ? decodeStatementCursor(query.cursor) : null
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
  // Both sides of every proof at one moment
  const body = await readSnapshot(db as Db, (tx) =>
    listStatements(tx, {
      cursor,
      limit: query.limit ?? STATEMENT_PAGE_SIZE,
      viewerId: session.user.id,
      now,
    })
  )
  return { status: 200, body }
})
