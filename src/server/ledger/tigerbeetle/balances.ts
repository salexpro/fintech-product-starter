import 'server-only'

import { inArray } from 'drizzle-orm'

import { customerAccountCode } from '~domain/ledger/accounts'
import { customerBalancesOf } from '~domain/ledger/customer-balance'
import { assets } from '~server/db/schema'

import { findAccounts } from '../accounts'
import { tigerBeetleNamespace } from '../choice'
import type { LedgerPort } from '../port'
import { tigerBeetle } from './client'
import { namespaceTag, uuidToInt } from './ids'
import { balanceIn, findAll, placeOf, wasUsed } from './records'

export const balances: LedgerPort['balances'] = async (db, accountCode) => {
  const [account] = await findAccounts(db, [accountCode])
  if (!account) return []
  const records = await findAll(tigerBeetle.queryAccounts, {
    user_data_128: uuidToInt(account.id),
    user_data_64: namespaceTag(await tigerBeetleNamespace(db)),
  })
  return records
    .filter(wasUsed)
    .map((record) => ({
      ...placeOf(record),
      amount: balanceIn(record, account),
    }))
    .sort(
      (a, b) =>
        a.asset.localeCompare(b.asset) || a.bucket.localeCompare(b.bucket)
    )
}

export const customerBalances: LedgerPort['customerBalances'] = async (
  db,
  customerId
) => {
  const held = await balances(db, customerAccountCode(customerId))
  if (held.length === 0) return []
  const rows = await db
    .select({
      code: assets.code,
      name: assets.name,
      kind: assets.kind,
      scale: assets.scale,
    })
    .from(assets)
    .where(
      inArray(
        assets.code,
        held.map(({ asset }) => asset)
      )
    )
  const assetOf = new Map(rows.map((row) => [row.code, row]))
  return customerBalancesOf(
    held.map(({ asset, bucket, amount }) => ({
      ...assetOf.get(asset)!,
      bucket,
      amount,
    }))
  )
}
