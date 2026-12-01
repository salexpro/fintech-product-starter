import type { Db } from '~server/db/client'
import { readSnapshot } from '~server/db/snapshot'
import { getLedgerHealthContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ledgerHealthView } from '~server/ledger/ops-ledger'

export const GET = defineRoute(getLedgerHealthContract)(async ({ db }) => {
  // Every check sees the same ledger, so a journal posted in between
  // cannot look like a mismatch
  const body = await readSnapshot(db as Db, (tx) => ledgerHealthView(tx))
  return { status: 200, body }
})
