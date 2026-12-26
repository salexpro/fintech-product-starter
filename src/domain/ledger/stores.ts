/** The databases that can hold the ledger (docs/adr/0013-ledger-store.md). */
export const LEDGER_STORES = ['postgres', 'tigerbeetle'] as const
export type LedgerStore = (typeof LEDGER_STORES)[number]

/**
 * How TigerBeetle and the register in Postgres can differ about one
 * journal:
 *
 * - `orphaned_lock`: TigerBeetle has the lock of a request whose commit
 *   was lost, nobody asked again, and nothing was decided about the record
 *   since. The only one that is put right without a person.
 * - `only_in_tigerbeetle`: any other journal whose commit was lost.
 * - `only_in_postgres`: TigerBeetle lost it, or is the wrong one.
 * - `different_entries`: both have it, and not with the same entries.
 */
export const LEDGER_DIFFERENCES = [
  'orphaned_lock',
  'only_in_tigerbeetle',
  'only_in_postgres',
  'different_entries',
] as const
export type LedgerDifference = (typeof LEDGER_DIFFERENCES)[number]
