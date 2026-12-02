import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { withTx } from '~server/db/client'
import { createDeposit } from '~server/transfers/create'
import {
  lockTransfer,
  parkTransfer,
  type Transfer,
} from '~server/transfers/moves'

import { createTestCustomer } from './test-customer'
import type { TestDb } from './test-db'

export interface ParkedTestDepositOptions {
  /** The customer it belongs to. A new one by default. */
  customerId?: string
  /** In cents. 25.00 dollars by default. */
  cents?: bigint
  /** When it was asked for. Now by default. */
  now?: Date
  /** When it was parked. `now` by default. */
  parkedAt?: Date
  /** Why it was parked. PROVIDER_RETRIES_EXHAUSTED by default. */
  reason?: string
}

/**
 * A deposit parked before the bank took it, the way the app parks one
 * whose hand-over stayed down: created through createDeposit, then
 * parked with parkTransfer. Nothing was posted, so it can go back to
 * `created` or on to `failed`, and neither moves money.
 *
 * Its `transfer.created` event stays pending. Run background work and
 * the handler finds the transfer parked and does nothing.
 */
export async function parkedTestDeposit(
  t: TestDb,
  options: ParkedTestDepositOptions = {}
): Promise<Transfer> {
  const customerId = options.customerId ?? (await createTestCustomer(t)).id
  const now = options.now ?? new Date()
  return withTx(t.db, async (tx) => {
    const { transfer } = await createDeposit(tx, {
      customerId,
      amount: options.cents ?? 25_00n,
      fundingSourceId: 'fs_demo_checking',
      actor: { type: 'system' },
      trigger: 'system',
      now,
    })
    const locked = await lockTransfer(tx, transfer.id)
    return parkTransfer(tx, locked!, {
      now: options.parkedAt ?? now,
      reason: options.reason ?? TRANSFER_REASONS.provider_retries_exhausted,
    })
  })
}
