import {
  AUDIT_PAGE_SIZE,
  decodeAuditCursor,
  listAuditEntries,
} from '~server/audit/ops-audit'
import { invalidCursorProblem } from '~server/audit/ops-cursor'
import { listAuditEntriesContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'

export const GET = defineRoute(listAuditEntriesContract)(async ({
  auth,
  db,
  query,
  session,
}) => {
  const cursor = query.cursor ? decodeAuditCursor(query.cursor) : null
  if (query.cursor && cursor === null) throw invalidCursorProblem()

  const page = await listAuditEntries(db, {
    actorType: query.actorType,
    actorId: query.actorId,
    action: query.action,
    targetType: query.targetType,
    targetId: query.targetId,
    minSeverity: query.minSeverity,
    from: query.from ? new Date(query.from) : undefined,
    to: query.to ? new Date(query.to) : undefined,
    cursor,
    limit: query.limit ?? AUDIT_PAGE_SIZE,
    auth,
    viewerId: session.user.id,
  })
  return { status: 200, body: page }
})
