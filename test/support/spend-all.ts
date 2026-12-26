import { personaByKey } from '~domain/demo/personas'
import { withdrawalLocked } from '~domain/ledger/templates'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import { customerBalances } from '~server/ledger/balances'
import { post } from '~server/ledger/post'
import type { TestDb } from '~test/setup/test-db'

/** The customer that every visitor of the demo who picks Jordan is. */
export async function jordanOfTheDemo({ db }: TestDb): Promise<string> {
  return (await customerOfUser(db, personaByKey('jordan')!.id))!.id
}

/** What a customer can spend of an asset, in minor units. */
export async function availableOf(
  { db }: TestDb,
  customerId: string,
  asset: 'USD' | 'ACUSD'
): Promise<bigint> {
  const balances = await customerBalances(db, customerId)
  return balances.find((one) => one.asset.code === asset)?.available ?? 0n
}

/** Leaves nothing to spend of an asset, as another visitor of the demo can. */
export async function spendAll(
  t: TestDb,
  customerId: string,
  asset: 'USD' | 'ACUSD'
): Promise<void> {
  const amount = await availableOf(t, customerId, asset)
  if (amount === 0n) return
  const transferId = crypto.randomUUID()
  await withTx(t.db, (tx) =>
    post(
      tx,
      { type: 'transfer', id: transferId },
      withdrawalLocked({ transferId, customerId, asset, amount })
    )
  )
}
