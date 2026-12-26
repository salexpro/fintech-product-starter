import 'server-only'

import type { LedgerPort } from '../port'
import { balances, customerBalances } from './balances'
import { health } from './health'
import { post, posted } from './post'

/**
 * The ledger in TigerBeetle, with its register in Postgres
 * (docs/ledger-tigerbeetle.md).
 */
export const tigerBeetleLedger: LedgerPort = {
  post,
  posted,
  balances,
  customerBalances,
  health,
}
