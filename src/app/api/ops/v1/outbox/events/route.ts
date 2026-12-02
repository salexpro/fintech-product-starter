import { invalidCursorProblem } from '~server/audit/ops-cursor'
import { listOutboxEventsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import {
  decodeEventCursor,
  listEvents,
  OUTBOX_PAGE_SIZE,
} from '~server/outbox/ops-events'

export const GET = defineRoute(listOutboxEventsContract)(async ({
  db,
  query,
  session,
}) => {
  const cursor = query.cursor ? decodeEventCursor(query.cursor) : null
  if (query.cursor && !cursor) throw invalidCursorProblem()

  const page = await listEvents(db, {
    status: query.status ?? 'unfinished',
    type: query.type,
    aggregateType: query.aggregateType,
    aggregateId: query.aggregateId,
    cursor,
    limit: query.limit ?? OUTBOX_PAGE_SIZE,
    viewerId: session.user.id,
  })
  return { status: 200, body: page }
})
