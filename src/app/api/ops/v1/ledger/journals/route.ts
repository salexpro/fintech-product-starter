import { invalidCursorProblem } from '~server/audit/ops-cursor'
import { listJournalsContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import {
  decodeJournalCursor,
  JOURNAL_PAGE_SIZE,
  listJournals,
} from '~server/ledger/ops-ledger'

export const GET = defineRoute(listJournalsContract)(async ({
  db,
  query,
  session,
}) => {
  const cursor = query.cursor ? decodeJournalCursor(query.cursor) : null
  if (query.cursor && !cursor) throw invalidCursorProblem()

  const page = await listJournals(db, {
    kind: query.kind,
    reference: query.reference,
    account: query.account,
    cursor,
    limit: query.limit ?? JOURNAL_PAGE_SIZE,
    viewerId: session.user.id,
  })
  return { status: 200, body: page }
})
