import 'server-only'

import { eq, sql } from 'drizzle-orm'
import type { Account, Transfer } from 'tigerbeetle-node'

import { TURN_AGAIN_CODE, TURN_CODE, TURN_LEDGER } from '~domain/ledger/codes'
import type { Tx } from '~server/db/client'
import { ledgerTurns } from '~server/db/schema'

import type { RecordRef } from '../port'
import { tigerBeetle } from './client'
import { namespaceTag, turnAccountIdOf, turnIdOf } from './ids'
import { filterOf } from './records'

/**
 * The turns of a record: what keeps two different decisions about it from
 * both landing.
 *
 * Every post is about one record and takes the next turn of it. Postgres
 * counts the turns that have committed. TigerBeetle gives each out once: a
 * chain starts with a guard, a transfer of nothing whose id is made of the
 * record and the turn. So two runs that start from the same committed state
 * ask for the same turn, and one of them gets it, however late the chain of
 * the other arrives.
 */

const nameOf = ({ type, id }: RecordRef) => `${type}:${id}`

/**
 * Counts the next turn of a record, and says which it is. Done right before
 * the turn is asked for in TigerBeetle: a run whose transaction has ended
 * fails here, and sends nothing.
 */
export async function takeTurn(tx: Tx, about: RecordRef): Promise<number> {
  const [{ turn }] = await tx
    .insert(ledgerTurns)
    .values({ record: nameOf(about), turn: 1 })
    .onConflictDoUpdate({
      target: ledgerTurns.record,
      set: { turn: sql`${ledgerTurns.turn} + 1` },
    })
    .returning({ turn: ledgerTurns.turn })
  return turn
}

/** The turn takeTurn() would give. */
export async function nextTurn(tx: Tx, about: RecordRef): Promise<number> {
  const [row] = await tx
    .select({ turn: ledgerTurns.turn })
    .from(ledgerTurns)
    .where(eq(ledgerTurns.record, nameOf(about)))
  return (row?.turn ?? 0) + 1
}

/**
 * The accounts every guard is between. TigerBeetle wants two, and nothing is
 * ever in them, so all databases on a cluster share them. They have no
 * namespaceTag: a query for the accounts of a ledger does not find them.
 */
export const TURN_ACCOUNTS = (['debit', 'credit'] as const).map(
  (side): Account => ({
    id: turnAccountIdOf(side),
    debits_pending: 0n,
    debits_posted: 0n,
    credits_pending: 0n,
    credits_posted: 0n,
    user_data_128: 0n,
    user_data_64: 0n,
    user_data_32: 0,
    reserved: 0,
    ledger: TURN_LEDGER,
    code: TURN_CODE,
    flags: 0,
    timestamp: 0n,
  })
)

export const guardIdOf = (
  namespace: string,
  about: RecordRef,
  turn: number
): bigint => turnIdOf(namespace, nameOf(about), turn)

/**
 * The guard of a turn. It says how many legs of journals are behind it.
 *
 * With none it is a change of state that moves no money, or, with `again`, a
 * run that asked for journals and found them all there. That one decided
 * nothing, and says so.
 */
export const guardOf = (
  namespace: string,
  about: RecordRef,
  turn: number,
  legs: number,
  { again = false } = {}
): Transfer => ({
  id: guardIdOf(namespace, about, turn),
  debit_account_id: TURN_ACCOUNTS[0].id,
  credit_account_id: TURN_ACCOUNTS[1].id,
  amount: 0n,
  pending_id: 0n,
  user_data_128: 0n,
  user_data_64: namespaceTag(namespace),
  user_data_32: legs,
  timeout: 0,
  ledger: TURN_LEDGER,
  code: again ? TURN_AGAIN_CODE : TURN_CODE,
  flags: 0,
  timestamp: 0n,
})

/** The legs behind a guard. A chain is written at once, so they are the next. */
export const legsBehind = async (guard: Transfer): Promise<Transfer[]> =>
  tigerBeetle.queryTransfers(
    filterOf({
      user_data_64: guard.user_data_64,
      timestamp_min: guard.timestamp + 1n,
      limit: guard.user_data_32,
    })
  )

/**
 * The last decision about a record that TigerBeetle holds, from this turn on.
 * Null when there is none.
 *
 * A request that was lost and sent again leaves turns too, and decides
 * nothing. They can come before the decision as well as after it.
 */
export async function lastDecision(
  namespace: string,
  about: RecordRef,
  from: number
): Promise<{ turn: number; guard: Transfer } | null> {
  let last = null
  for (let turn = from; ; turn += 1) {
    const [guard] = await tigerBeetle.lookupTransfers([
      guardIdOf(namespace, about, turn),
    ])
    if (!guard) return last
    if (guard.code !== TURN_AGAIN_CODE) last = { turn, guard }
  }
}
