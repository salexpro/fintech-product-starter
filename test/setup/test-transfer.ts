import type { ParkReason } from '~domain/approvals/policy'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import type { AddressDetails } from '~domain/travel-rule/details'
import { withTx } from '~server/db/client'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import { clearScreened } from '~server/transfers/clear'
import { addDestination } from '~server/transfers/destinations'
import {
  lockTransfer,
  parkTransfer,
  type Transfer,
} from '~server/transfers/moves'

import { openReview } from '~server/travel-rule/review'
import { lockRecord } from '~server/travel-rule/store'

import { createTestCustomer, fundTestAcusd } from './test-customer'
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
  reason?: ParkReason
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

/** What a customer says of an address that is a wallet of their own. */
export const OWN_WALLET: AddressDetails = {
  heldBy: 'self_hosted',
  providerId: null,
  recipient: 'self',
  recipientName: null,
}

/**
 * A send of 25 ACUSD whose Travel Rule record waits for a person,
 * because its provider is not on the list: made and moved through the
 * functions the app uses. Its record is at version 2. Its events stay
 * pending, and find nothing to do.
 */
export async function reviewedTestSend(
  t: TestDb,
  options: { customerId?: string; now?: Date } = {}
): Promise<Transfer> {
  const customerId = options.customerId ?? (await createTestCustomer(t)).id
  const now = options.now ?? new Date()
  await fundTestAcusd(t, customerId, 100_00n)
  return withTx(t.db, async (tx) => {
    const actor = { type: 'system' } as const
    const address = `0x${crypto.randomUUID().replaceAll('-', '')}00000011`
    const destination = await addDestination(tx, {
      customerId,
      label: 'Another provider',
      address,
      details: { ...OWN_WALLET, heldBy: 'provider' },
      actor,
      now,
      coolOffHours: 0,
    })
    const { transfer } = await createWithdrawal(tx, {
      customerId,
      amount: 25_000000n,
      destinationId: destination.id,
      actor,
      trigger: 'system',
      now,
    })
    await clearScreened(tx, transfer, {})
    const record = await lockRecord(tx, transfer.id)
    await openReview(tx, record!, {
      reason: 'PROVIDER_NOT_REACHABLE',
      now,
      // What the vendor says of an address it does not know
      changes: { assessedHolderId: null, controlShown: true },
    })
    return (await lockTransfer(tx, transfer.id))!
  })
}
