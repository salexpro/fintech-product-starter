import 'server-only'

import { sql } from 'drizzle-orm'

import type { Persona } from '~domain/demo/personas'
import { demoToppedUp, shortfallOf } from '~domain/demo/top-up'
import { ASSETS } from '~domain/money/assets'
import { formatDecimal } from '~domain/money/decimal'
import { writeAudit } from '~server/audit/write'
import { customerOfUser } from '~server/customers'
import { withTx, type Db } from '~server/db/client'
import { describeError } from '~server/describe-error'
import { customerBalances } from '~server/ledger/balances'
import { post } from '~server/ledger/post'

/**
 * Fills up a demo customer whose money has run low, and says whether it
 * did. The journal and its audit row are one transaction.
 *
 * Two visitors can arrive at the same moment, and it is filled up once:
 * they take turns, and the second one reads a balance that is full. The
 * turn is a lock of its own, so nobody's payment waits for it.
 *
 * Most sign-ins find enough, after one read and with no lock.
 */
export async function topUpDemoCustomer(
  db: Db,
  persona: Pick<Persona, 'id' | 'key'>,
  requestId?: string
): Promise<boolean> {
  const customer = await customerOfUser(db, persona.id)
  if (!customer) return false
  const shortfall = async (executor: Parameters<typeof customerBalances>[0]) =>
    shortfallOf(persona.key, await customerBalances(executor, customer.id))
  if (!(await shortfall(db))) return false

  return withTx(db, async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`demo.top_up:${customer.id}`}, 0))`
    )
    const amounts = await shortfall(tx)
    if (!amounts) return false

    const topUpId = crypto.randomUUID()
    const [{ journal }] = await post(
      tx,
      // It is about no record. A made-up id stands in, as in persona:fund
      { type: 'transfer', id: topUpId },
      demoToppedUp({ topUpId, customerId: customer.id, ...amounts })
    )
    const added = (asset: string, cents: bigint) =>
      cents > 0n ? { [asset]: formatDecimal(cents, ASSETS.USD.scale) } : {}
    await writeAudit(tx, {
      actor: { type: 'system' },
      action: 'ledger.journal.posted',
      entity: { type: 'ledger_journal', id: journal.id },
      trigger: 'system',
      requestId,
      after: {
        kind: journal.kind,
        reference: topUpId,
        customerId: customer.id,
        ...added('USD', amounts.usd),
        ...added('ACUSD', amounts.acusd),
      },
    })
    return true
  })
}

/**
 * The same, for a sign-in, which it never stops: a visitor who comes in
 * and finds little is better off than one who does not come in.
 */
export async function tryTopUp(
  ...args: Parameters<typeof topUpDemoCustomer>
): Promise<void> {
  try {
    await topUpDemoCustomer(...args)
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'demo.top_up.failed',
        persona: args[1].key,
        requestId: args[2],
        error: describeError(error),
      })
    )
  }
}
