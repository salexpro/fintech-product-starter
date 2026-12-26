import 'server-only'

import { serverEnv } from '~server/env'

import type { LedgerPort } from './port'
import { postgresLedger } from './postgres'

/** The one place that chooses. LEDGER_STORE holds for the whole app. */
const chosen = async (): Promise<LedgerPort> =>
  serverEnv().LEDGER_STORE === 'tigerbeetle'
    ? // Imported here, so that an app on Postgres never loads it
      (await import('./tigerbeetle')).tigerBeetleLedger
    : postgresLedger

/** The ledger, in the store this app runs on. */
export const ledger: LedgerPort = {
  post: async (...args) => (await chosen()).post(...args),
  posted: async (...args) => (await chosen()).posted(...args),
  balances: async (...args) => (await chosen()).balances(...args),
  customerBalances: async (...args) =>
    (await chosen()).customerBalances(...args),
  health: async (...args) => (await chosen()).health(...args),
}
