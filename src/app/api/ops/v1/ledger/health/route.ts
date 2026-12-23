import { getLedgerHealthContract } from '~server/http/contracts'
import { defineRoute } from '~server/http/define-route'
import { ledgerHealthView } from '~server/ledger/ops-ledger'

export const GET = defineRoute(getLedgerHealthContract)(async ({ db }) => {
  return { status: 200, body: await ledgerHealthView(db) }
})
