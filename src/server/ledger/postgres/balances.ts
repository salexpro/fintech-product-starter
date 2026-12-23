import 'server-only'

import { asc, eq } from 'drizzle-orm'

import { customerAccountCode } from '~domain/ledger/accounts'
import { customerBalancesOf } from '~domain/ledger/customer-balance'
import { assets, ledgerAccounts, ledgerBalances } from '~server/db/schema'

import type { Balance, LedgerPort } from '../port'

export const balances: LedgerPort['balances'] = async (db, accountCode) => {
  const rows = await db
    .select({
      asset: ledgerBalances.asset,
      bucket: ledgerBalances.bucket,
      amount: ledgerBalances.amount,
    })
    .from(ledgerBalances)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, ledgerBalances.accountId))
    .where(eq(ledgerAccounts.code, accountCode))
    .orderBy(asc(ledgerBalances.asset), asc(ledgerBalances.bucket))
  return rows as Balance[]
}

export const customerBalances: LedgerPort['customerBalances'] = async (
  db,
  customerId
) =>
  customerBalancesOf(
    await db
      .select({
        code: assets.code,
        name: assets.name,
        kind: assets.kind,
        scale: assets.scale,
        bucket: ledgerBalances.bucket,
        amount: ledgerBalances.amount,
      })
      .from(ledgerBalances)
      .innerJoin(
        ledgerAccounts,
        eq(ledgerAccounts.id, ledgerBalances.accountId)
      )
      .innerJoin(assets, eq(assets.code, ledgerBalances.asset))
      .where(eq(ledgerAccounts.code, customerAccountCode(customerId)))
  )
