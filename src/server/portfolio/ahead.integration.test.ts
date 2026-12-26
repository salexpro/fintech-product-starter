import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { mintAccepted } from '~domain/ledger/templates'
import { priceBand, simulatedPriceAt } from '~domain/market/walk'
import { requestConversion } from '~server/conversions/create'
import { withTx, type Tx } from '~server/db/client'
import { setRouteRuntime } from '~server/http/runtime'
import { post } from '~server/ledger'
import { closeLedger } from '~server/ledger/tigerbeetle/client'
import { applyBrokerOrder } from '~server/orders/progress'
import { lockOrder } from '~server/orders/store'
import { clearScreened } from '~server/transfers/clear'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import {
  initiatedJournal,
  lockTransfer,
  moveTransfer,
  settleTransfer,
  type Transfer,
} from '~server/transfers/moves'
import { createTestAuth } from '~test/setup/test-auth'
import { createTestCustomer } from '~test/setup/test-customer'
import type { TestDb } from '~test/setup/test-db'
import { placeTestOrder } from '~test/setup/test-orders'
import {
  createTigerBeetleDb,
  setTigerBeetleStore,
  tigerBeetleInfo,
} from '~test/setup/test-tigerbeetle'

import { portfolioHistoryOf, portfolioOf } from './index'

// With the ledger in TigerBeetle a balance can be ahead of the entries: a
// step moved the money, and its commit is not there yet, or was lost. The
// total is what the balance says. The line of the past must not move by
// money that was not there, and nobody may read that the prices brought it.

setTigerBeetleStore()

const DAY = 24 * 3_600_000
const SHARE = 1_000_000n
const system = { type: 'system' } as const

let t: TestDb
/** The app's clock. */
let now = new Date('2026-05-04T09:00:00.000Z')
const ago = (ms: number) => new Date(now.getTime() - ms)

/** Runs a step and loses its commit: only TigerBeetle has it. */
async function lose(step: (tx: Tx) => Promise<unknown>) {
  const lost = new Error('The commit is lost')
  await expect(
    withTx(t.db, async (tx) => {
      await step(tx)
      throw lost
    })
  ).rejects.toBe(lost)
}

const settle =
  ({ id }: Transfer, at = now) =>
  async (tx: Tx) =>
    settleTransfer(tx, (await lockTransfer(tx, id))!, at)

/** A deposit the bank has, asked for at a moment. */
const depositAt = (customerId: string, amount: bigint, at: Date) =>
  withTx(t.db, async (tx) => {
    const { transfer } = await createDeposit(tx, {
      customerId,
      amount,
      fundingSourceId: 'fs_demo_checking',
      actor: system,
      now: at,
    })
    return moveTransfer(tx, transfer, {
      to: 'submitted',
      journals: [initiatedJournal(transfer)],
    })
  })

/** Somebody with dollars that arrived nine days ago. */
async function customerWith(cents: bigint) {
  const { id } = await createTestCustomer(t)
  const arrived = ago(9 * DAY)
  await withTx(t.db, settle(await depositAt(id, cents, arrived), arrived))
  return id
}

/** The totals of the past, each once, and the last point of the line. */
async function lineOf(customerId: string, range: '1D' | '1W' | '1M') {
  const history = await portfolioHistoryOf(t.db, customerId, range, now)
  const { points, ...rest } = history
  return {
    ...rest,
    past: [...new Set(points.slice(0, -1).map(({ total }) => total))],
    last: points.at(-1),
  }
}

const totalNow = async (customerId: string) =>
  (await portfolioOf(t.db, customerId, now)).total

describe.skipIf(!tigerBeetleInfo)('a balance ahead of its entries', () => {
  beforeAll(async () => {
    t = await createTigerBeetleDb()
    setRouteRuntime({
      databaseConfigured: true,
      db: t.db,
      auth: createTestAuth(t).adapter,
      now: () => now,
    })
  })
  afterAll(async () => {
    setRouteRuntime(undefined)
    closeLedger()
    await t?.close()
  })

  it('adds a deposit to the end of the line, and not to the past', async () => {
    const id = await customerWith(40_00n)
    const deposit = await depositAt(id, 100_00n, ago(DAY / 2))
    await lose(settle(deposit))

    const { total, dayAgo } = await portfolioOf(t.db, id, now)
    expect([total, dayAgo?.total]).toEqual([140_00n, 40_00n])
    const line = {
      since: null,
      past: [40_00n],
      last: { at: now, total: 140_00n },
      moneyIn: 100_00n,
      moneyOut: 0n,
      gain: 0n,
    }
    expect(await lineOf(id, '1W')).toMatchObject(line)
    expect(await lineOf(id, '1M')).toMatchObject({
      ...line,
      since: ago(9 * DAY),
      moneyIn: 140_00n,
    })

    // The step runs again, and finds in TigerBeetle what it did
    await withTx(t.db, settle(deposit))
    expect(await totalNow(id)).toBe(140_00n)
    expect(await lineOf(id, '1W')).toMatchObject(line)
  })

  it('reads the same before a commit and after it', async () => {
    const id = await customerWith(40_00n)
    const deposit = await depositAt(id, 100_00n, ago(DAY / 2))
    const read = async () => [await totalNow(id), await lineOf(id, '1W')]
    const between = await withTx(t.db, async (tx) => {
      await settle(deposit)(tx)
      // On another connection, which cannot see what this one wrote
      return read()
    })
    expect(between[0]).toBe(140_00n)
    expect(await read()).toEqual(between)
  })

  it('begins the line of a first deposit now', async () => {
    const { id } = await createTestCustomer(t)
    await lose(settle(await depositAt(id, 100_00n, ago(DAY / 2))))
    expect(await lineOf(id, '1M')).toMatchObject({
      since: now,
      past: [],
      last: { at: now, total: 100_00n },
      moneyIn: 100_00n,
      gain: 0n,
    })
  })

  it('takes a withdrawal that left off the end of the line', async () => {
    const id = await customerWith(100_00n)
    const withdrawal = await withTx(t.db, async (tx) => {
      const { transfer } = await createWithdrawal(tx, {
        customerId: id,
        amount: 40_00n,
        fundingSourceId: 'fs_demo_checking',
        actor: system,
        now: ago(DAY),
      })
      await clearScreened(tx, transfer, {})
      return moveTransfer(tx, (await lockTransfer(tx, transfer.id))!, {
        to: 'submitted',
      })
    })
    await lose(settle(withdrawal))
    expect(await totalNow(id)).toBe(60_00n)
    expect(await lineOf(id, '1W')).toMatchObject({
      past: [100_00n],
      last: { at: now, total: 60_00n },
      moneyIn: 0n,
      moneyOut: 40_00n,
      gain: 0n,
    })
  })

  it('does not take a conversion for money in or out', async () => {
    const id = await customerWith(100_00n)
    const { id: conversionId } = await withTx(t.db, (tx) =>
      requestConversion(tx, {
        customerId: id,
        direction: 'mint',
        usdAmount: 40_00n,
        now: ago(DAY / 24),
        actor: system,
        trigger: 'manual',
      })
    )
    const mint = { conversionId, customerId: id, usdAmount: 40_00n }
    await lose((tx) =>
      post(tx, { type: 'conversion', id: conversionId }, ...mintAccepted(mint))
    )
    const { positions } = await portfolioOf(t.db, id, now)
    expect(positions.map(({ asset, owned }) => [asset, owned])).toEqual([
      ['USD', 60_00n],
      ['ACUSD', 40_000000n],
    ])
    expect(await lineOf(id, '1W')).toMatchObject({
      past: [100_00n],
      last: { at: now, total: 100_00n },
      moneyIn: 0n,
      moneyOut: 0n,
      gain: 0n,
    })
  })

  it('has a trade at its price, and what that was worth from the prices', async () => {
    const id = await customerWith(10_00n)
    const price = priceBand('NOVA').low
    const order = await placeTestOrder(t, {
      now: ago(DAY / 24),
      customerId: id,
      stuck: false,
    })
    const before = (await totalNow(id))!
    const fill = async (tx: Tx) =>
      applyBrokerOrder(tx, (await lockOrder(tx, order.id))!, {
        ref: order.providerRef!,
        status: 'filled',
        reason: null,
        fills: [
          {
            fillId: 'one',
            quantity: SHARE,
            price,
            executedAt: now,
            settlesAt: now,
          },
        ],
      })
    await lose(fill)
    // The cent above for what it cost, the cent below for what it is worth
    const gain = simulatedPriceAt('NOVA', now) / 100n - (price + 99n) / 100n
    expect(gain).not.toBe(0n)
    expect(await totalNow(id)).toBe(before + gain)
    const line = await lineOf(id, '1W')
    expect(line.last).toEqual({ at: now, total: before + gain })
    expect(line.gain).toBe(gain)
    // The dollars for the order came with no record, so they are of today
    expect(line).toMatchObject({ moneyIn: before - 10_00n, moneyOut: 0n })

    // What the share has cost is not known before its fill is recorded here
    const share = async () =>
      (await portfolioOf(t.db, id, now)).positions.find(
        ({ asset }) => asset === 'NOVA'
      )
    expect(await share()).toMatchObject({ owned: SHARE, cost: null })
    await withTx(t.db, fill)
    expect(await share()).toMatchObject({
      owned: SHARE,
      cost: { total: (price + 99n) / 100n },
    })
  })

  it('is at the date of its record once the step ran again', async () => {
    const id = await customerWith(40_00n)
    const deposit = await depositAt(id, 100_00n, ago(DAY / 2))
    await lose(settle(deposit))
    const lostAt = now
    now = new Date(now.getTime() + DAY / 4)
    await withTx(t.db, settle(deposit))
    const { points } = await portfolioHistoryOf(t.db, id, '1D', now)
    const settledAt = now
    now = new Date(now.getTime() + DAY / 4)
    const later = await portfolioHistoryOf(t.db, id, '1D', now)
    const at = (moment: Date, line = later.points) =>
      line.findLast((one) => one.at <= moment)?.total
    expect(points.at(-1)).toEqual({ at: settledAt, total: 140_00n })
    expect(at(lostAt)).toBe(40_00n)
    expect(at(new Date(settledAt.getTime() - 1))).toBe(40_00n)
    expect(at(new Date(settledAt.getTime() + DAY / 24))).toBe(140_00n)
    expect(later).toMatchObject({ moneyIn: 100_00n, gain: 0n })
  })
})
