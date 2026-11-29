import 'server-only'

import { eq, inArray, sql } from 'drizzle-orm'

import {
  customerAccount,
  PLATFORM_ACCOUNTS,
  type AccountDefinition,
} from '~domain/ledger/accounts'
import type { Executor } from '~server/db/client'
import { ledgerAccounts } from '~server/db/schema'

export type LedgerAccount = typeof ledgerAccounts.$inferSelect

const rowOf = (account: AccountDefinition) => ({
  code: account.code,
  kind: account.kind,
  normalSide: account.normalSide,
  allowNegative: account.allowNegative,
  name: account.name,
})

/**
 * Makes sure the platform accounts exist. Part of the seed. An existing
 * account keeps its rules: only its name is refreshed.
 */
export async function ensurePlatformAccounts(db: Executor) {
  await db
    .insert(ledgerAccounts)
    .values(Object.values(PLATFORM_ACCOUNTS).map(rowOf))
    .onConflictDoUpdate({
      target: ledgerAccounts.code,
      set: { name: sql`excluded.name` },
    })
}

/**
 * Opens the ledger account of a customer, or returns the one that is
 * already there. Safe to call from two requests at once.
 */
export async function openCustomerAccount(
  db: Executor,
  customerId: string
): Promise<LedgerAccount> {
  const account = customerAccount(customerId)
  await db
    .insert(ledgerAccounts)
    .values(rowOf(account))
    .onConflictDoNothing({ target: ledgerAccounts.code })
  const [row] = await db
    .select()
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.code, account.code))
  return row
}

/** The accounts with these codes. Codes without a row are left out. */
export function findAccounts(
  db: Executor,
  codes: readonly string[]
): Promise<LedgerAccount[]> {
  if (codes.length === 0) return Promise.resolve([])
  return db
    .select()
    .from(ledgerAccounts)
    .where(inArray(ledgerAccounts.code, [...codes]))
}
