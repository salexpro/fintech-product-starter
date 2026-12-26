import 'server-only'

import { setTimeout as sleep } from 'node:timers/promises'

import { isInTigerBeetle } from './choice'

/**
 * How long the health check waits. A new client has its first answer after
 * less than a second, and a call by itself would try for four.
 */
const WAIT_MS = 1_500

/**
 * Whether the database of the ledger answers. Null with the ledger in
 * Postgres, where it has none of its own.
 */
export async function isLedgerReachable(): Promise<boolean | null> {
  if (!isInTigerBeetle()) return null
  // Imported here, so that an app on Postgres never loads it
  const { tigerBeetle } = await import('./tigerbeetle/client')
  return Promise.race([
    // Any id will do: that there is no such account is an answer too
    tigerBeetle.lookupAccounts([1n]).then(
      () => true,
      () => false
    ),
    sleep(WAIT_MS, false, { ref: false }),
  ])
}
