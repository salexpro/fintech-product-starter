import 'server-only'

import { createHash } from 'node:crypto'

import type { Bucket } from '~domain/ledger/buckets'
import type { Journal } from '~domain/ledger/journal'
import type { AssetCode } from '~domain/money/assets'
import { isUuid } from '~domain/shared/uuid'

/**
 * The ids TigerBeetle knows this ledger's accounts and transfers by.
 *
 * Each is worked out from what it names, so nothing has to be stored and a
 * retry always sends the same ones. They are written into a ledger nobody
 * can edit: a change to anything here would make a retry post twice.
 *
 * The namespace is a random UUID each app database has for itself. It
 * keeps two databases apart on one cluster, since both can have the same
 * account ids. A copy of a database has its namespace too, and is refused
 * (../choice.ts).
 */

const MAX_ID = 2n ** 128n - 1n

/** TigerBeetle refuses 0 and the highest number as an id. */
export const allowedId = (id: bigint): bigint =>
  id === 0n ? 1n : id === MAX_ID ? MAX_ID - 1n : id

/** The first bits of a SHA-256. JSON keeps ("a:b", "c") apart from ("a", "b:c"). */
const hashOf = (bits: 64 | 128, parts: readonly (string | number)[]) =>
  BigInt(
    `0x${createHash('sha256')
      .update(JSON.stringify(parts))
      .digest('hex')
      .slice(0, bits / 4)}`
  )

/** The id of the account that holds one bucket of one asset of an account. */
export const accountIdOf = (
  namespace: string,
  account: {
    /** Of the row in ledger_accounts. */
    id: string
    asset: AssetCode
    bucket: Bucket
  }
): bigint =>
  allowedId(
    hashOf(128, [
      'account',
      namespace,
      account.id,
      account.asset,
      account.bucket,
    ])
  )

/**
 * The id of one pair of a journal (pairsOf), numbered from 0.
 *
 * It names the event and not the amounts. The same event with another
 * amount has the same id, so TigerBeetle refuses it. The event of a journal
 * that undoes another is that other journal, whatever kind it is posted
 * under, so one journal is undone once.
 *
 * A refusal such as not enough funds spends an id for good. `attempt`,
 * from 0, gives the next try an id of its own. Only try the next number
 * once this one has answered `id_already_failed`: that is what makes sure
 * that two of them never both exist.
 */
export const transferIdOf = (
  namespace: string,
  journal: Pick<Journal, 'kind' | 'reference' | 'reverses'>,
  leg: number,
  attempt: number
): bigint =>
  allowedId(
    hashOf(128, [
      'transfer',
      namespace,
      ...(journal.reverses
        ? ['reverses', journal.reverses]
        : ['event', journal.kind, journal.reference]),
      leg,
      attempt,
    ])
  )

/** The id of the guard of one turn of a record (turns.ts), counted from 1. */
export const turnIdOf = (
  namespace: string,
  record: string,
  turn: number
): bigint => allowedId(hashOf(128, ['turn', namespace, record, turn]))

/** The id of one of the two accounts the guards are between. */
export const turnAccountIdOf = (side: 'debit' | 'credit'): bigint =>
  allowedId(hashOf(128, ['turns', side]))

/**
 * What to put in `user_data_64` of every account and transfer, and in every
 * query. A query by account or by reference alone also finds the records of
 * another database on the cluster that has the same ids in it.
 */
export const namespaceTag = (namespace: string): bigint =>
  hashOf(64, ['namespace', namespace]) || 1n

/**
 * A UUID as the number for `user_data_128`: of the account in
 * ledger_accounts, or of a journal's reference. The UUID of all zeros is
 * refused, because a query reads 0 as "any".
 */
export function uuidToInt(uuid: string): bigint {
  const value = isUuid(uuid) ? BigInt(`0x${uuid.replaceAll('-', '')}`) : 0n
  if (value === 0n) throw new RangeError('Not a UUID that TigerBeetle can hold')
  return value
}

/** The UUID a number was made from. */
export const intToUuid = (value: bigint): string =>
  value
    .toString(16)
    .padStart(32, '0')
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5')
