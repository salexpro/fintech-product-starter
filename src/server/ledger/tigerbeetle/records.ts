import 'server-only'

import type { Account, QueryFilter } from 'tigerbeetle-node'
import { AccountFlags } from 'tigerbeetle-node/dist/bindings.js'

import type { Bucket } from '~domain/ledger/buckets'
import { ASSET_LEDGERS, BUCKET_CODES } from '~domain/ledger/codes'
import type { AssetCode } from '~domain/money/assets'

import type { LedgerAccount } from '../accounts'
import { accountIdOf, namespaceTag, uuidToInt } from './ids'

/** One bucket of one asset of an account, as TigerBeetle keeps it. */
export const accountRecord = (
  namespace: string,
  account: LedgerAccount,
  asset: AssetCode,
  bucket: Bucket
): Account => ({
  id: accountIdOf(namespace, { id: account.id, asset, bucket }),
  debits_pending: 0n,
  debits_posted: 0n,
  credits_pending: 0n,
  credits_posted: 0n,
  user_data_128: uuidToInt(account.id),
  user_data_64: namespaceTag(namespace),
  user_data_32: 0,
  reserved: 0,
  ledger: ASSET_LEDGERS[asset],
  code: BUCKET_CODES[bucket],
  // The floor of zero, on the account's normal side
  flags: account.allowNegative
    ? AccountFlags.none
    : account.normalSide === 'credit'
      ? AccountFlags.debits_must_not_exceed_credits
      : AccountFlags.credits_must_not_exceed_debits,
  timestamp: 0n,
})

/** What an account holds, on its normal side. */
export const balanceIn = (
  record: Account,
  { normalSide }: Pick<LedgerAccount, 'normalSide'>
): bigint =>
  normalSide === 'credit'
    ? record.credits_posted - record.debits_posted
    : record.debits_posted - record.credits_posted

/**
 * Whether a journal ever moved it. An account is made before its first
 * transfer, and stays when that transfer is refused.
 */
export const wasUsed = (record: Account): boolean =>
  record.debits_posted > 0n || record.credits_posted > 0n

const nameOf = <Name extends string>(
  numbers: Readonly<Record<Name, number>>,
  number: number
): Name => {
  const name = (Object.keys(numbers) as Name[]).find(
    (candidate) => numbers[candidate] === number
  )
  // Left out, it would be money nobody is shown
  if (!name)
    throw new Error(`TigerBeetle holds a code with no name here: ${number}`)
  return name
}

/** Which asset and bucket an account is. */
export const placeOf = (record: Pick<Account, 'ledger' | 'code'>) => ({
  asset: nameOf<AssetCode>(ASSET_LEDGERS, record.ledger),
  bucket: nameOf<Bucket>(BUCKET_CODES, record.code),
})

/** A filter for these fields. TigerBeetle reads 0 as "any". */
export const filterOf = (
  fields: Partial<QueryFilter> & Pick<QueryFilter, 'limit'>
): QueryFilter => ({
  user_data_128: 0n,
  user_data_64: 0n,
  user_data_32: 0,
  ledger: 0,
  code: 0,
  timestamp_min: 0n,
  timestamp_max: 0n,
  flags: 0,
  ...fields,
})

/**
 * Everything a query finds, oldest first, page by page. The client puts
 * queries of a small page into one request.
 */
export async function findAll<T extends { timestamp: bigint }>(
  ask: (filter: QueryFilter) => Promise<T[]>,
  filter: Partial<QueryFilter>,
  pageSize = 32
): Promise<T[]> {
  const found: T[] = []
  for (;;) {
    const page = await ask(
      filterOf({
        timestamp_min: (found.at(-1)?.timestamp ?? -1n) + 1n,
        limit: pageSize,
        ...filter,
      })
    )
    found.push(...page)
    if (page.length < pageSize) return found
  }
}
