import 'server-only'

import type { Sweeper } from '~server/work/sweepers'

import { isInTigerBeetle } from './choice'

/**
 * Compares TigerBeetle with the register, and gives back the locks of lost
 * requests (tigerbeetle/sweeper.ts). With the ledger in Postgres there is
 * nothing to compare, and it does not run.
 */
export const ledgerSweeper: Sweeper = {
  name: 'ledger.tigerbeetle',
  isNeeded: isInTigerBeetle,
  // Imported here, so that an app on Postgres never loads it
  run: async (db, context) =>
    (await import('./tigerbeetle/sweeper')).sweep(db, context),
}
