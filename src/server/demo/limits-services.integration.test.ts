import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  DEMO_MAX_CONVERSION,
  DEMO_MAX_DEPOSIT,
  DEMO_MAX_ORDER_QUANTITY,
  DEMO_MAX_WITHDRAWAL,
} from '~domain/demo/limits'
import { SHARE_SCALE } from '~domain/money/assets'
import { requestConversion } from '~server/conversions'
import { withTx } from '~server/db/client'
import { customers } from '~server/db/schema'
import { placeOrder } from '~server/orders'
import {
  addDestination,
  createDeposit,
  createWithdrawal,
} from '~server/transfers'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { OWN_WALLET } from '~test/setup/test-transfer'

import { demoMode } from './mode'

// The demo's caps are on requests: defineRoute applies them to what a
// visitor sends. The services behind the routes never ask. The nightly
// reset builds the demo world by calling those services, and with demo
// mode on it has to be able to make whatever the world needs.

vi.mock('~server/demo/mode', () => ({ demoMode: () => true }))

let t: TestDb
let customerId: string
const now = new Date()
const system = { type: 'system' } as const

beforeAll(async () => {
  t = await createTestDb()
  customerId = (await createTestCustomer(t)).id
  // No longer a new customer, whose limits over time are below what is
  // asked for here. Those hold for a service too (docs/limits.md)
  await t.db
    .update(customers)
    .set({ verifiedAt: new Date(now.getTime() - 100 * 24 * 3_600_000) })
    .where(eq(customers.id, customerId))
  await fundTestCustomer(t, customerId, 50_000_00n)
})

afterAll(() => t.close())

describe('with demo mode on, a service called directly', () => {
  it('is in demo mode, so the test means something', () => {
    expect(demoMode()).toBe(true)
  })

  it('takes a deposit past the demo cap', async () => {
    const amount = DEMO_MAX_DEPOSIT * 2n
    const { transfer } = await withTx(t.db, (tx) =>
      createDeposit(tx, {
        customerId,
        amount,
        fundingSourceId: 'fs_demo_checking',
        actor: system,
        now,
      })
    )
    expect(transfer.amount).toBe(amount)
  })

  it('takes a withdrawal past the demo cap', async () => {
    const amount = DEMO_MAX_WITHDRAWAL.USD * 2n
    const { transfer } = await withTx(t.db, (tx) =>
      createWithdrawal(tx, {
        customerId,
        amount,
        fundingSourceId: 'fs_demo_checking',
        actor: system,
        now,
      })
    )
    expect(transfer.amount).toBe(amount)
  })

  it('takes an order past the demo cap', async () => {
    const quantity = DEMO_MAX_ORDER_QUANTITY * 2n
    const order = await withTx(t.db, (tx) =>
      placeOrder(tx, {
        customerId,
        symbol: 'ORBT',
        side: 'buy',
        type: 'market',
        quantity,
        limitPrice: null,
        now,
        actor: system,
        trigger: 'manual',
      })
    )
    expect(order.quantity).toBe(quantity)
    expect(quantity / 10n ** BigInt(SHARE_SCALE)).toBe(50n)
  })

  it('takes a conversion past the demo cap', async () => {
    const usdAmount = DEMO_MAX_CONVERSION * 2n
    const conversion = await withTx(t.db, (tx) =>
      requestConversion(tx, {
        customerId,
        direction: 'mint',
        usdAmount,
        now,
        actor: system,
        trigger: 'manual',
      })
    )
    expect(conversion.usdAmount).toBe(usdAmount)
  })

  it('takes a name for an address that is not on the demo list', async () => {
    const destination = await withTx(t.db, (tx) =>
      addDestination(tx, {
        customerId,
        label: 'Seeded by the world',
        address: '0x600d0000000000000000000000000000000000ab',
        details: OWN_WALLET,
        actor: system,
        now,
        coolOffHours: 0,
      })
    )
    expect(destination.label).toBe('Seeded by the world')
  })
})
