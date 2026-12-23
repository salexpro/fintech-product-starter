import 'server-only'

import type { LedgerPort } from '../port'
import { balances, customerBalances } from './balances'
import { health } from './health'
import { post, posted } from './post'

/** The ledger in Postgres: everything commits with the caller's transaction. */
export const postgresLedger: LedgerPort = {
  post,
  posted,
  balances,
  customerBalances,
  health,
}
