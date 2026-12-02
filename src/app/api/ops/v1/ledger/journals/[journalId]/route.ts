import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { getJournalContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { journalView } from '~server/ledger/ops-ledger'

export const GET = defineRoute(getJournalContract)(async ({
  db,
  params,
  session,
}) => {
  const body = await readSnapshot(db as Db, (tx) =>
    journalView(tx, params.journalId, session.user.id)
  )
  return { status: 200, body }
})
