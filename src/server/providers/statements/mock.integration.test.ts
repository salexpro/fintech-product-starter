import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { priceBand } from '~domain/market/walk'
import { fillAmountFor } from '~domain/orders/fills'
import { checkStatement } from '~domain/reconciliation/statement'
import { mockProviderRecords } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { createMockBroker } from '../broker/mock'
import { ProviderError } from '../errors'
import { mockSettleSeconds } from '../mock'
import { createMockRails } from '../rails/mock'
import { createMockStatements } from './mock'

let t: TestDb
const db = { db: () => t.db }
const statements = createMockStatements(db)
const rails = createMockRails(db)
const broker = createMockBroker({ store: db })

beforeAll(async () => {
  t = await createTestDb()
  // Not a rule somebody has to remember: the ledger, the transfers and
  // the orders are not there, and the bank writes its statements
  await t.db.execute(
    sql`DROP TABLE ledger_entries, ledger_balances, ledger_journals, transfers, orders, order_fills CASCADE`
  )
})
afterAll(() => t.close())
beforeEach(async () => {
  await t.db.delete(mockProviderRecords)
})

const at = (day: number, hour = 10, minute = 0) =>
  new Date(Date.UTC(2026, 2, day, hour, minute))

let count = 0
const submit = (
  direction: 'deposit' | 'payout',
  amount: bigint,
  now = at(2)
) => {
  count += 1
  const input = {
    key: `${direction}-${count}`,
    transferId: `transfer-${count}`,
    asset: 'USD',
    amount,
    fundingSourceId: 'fs_demo_checking',
    now,
  } as const
  return direction === 'deposit'
    ? rails.submitDeposit(input)
    : rails.submitPayout(input)
}

/** The first statement, as of a moment, with its lines cut to the facts. */
async function firstDay(now = at(3)) {
  const statement = await statements.nextStatement({ afterSequence: null, now })
  expect(statement).not.toBeNull()
  expect(checkStatement(statement!, null)).toBeNull()
  return {
    ...statement!,
    facts: statement!.lines.map(
      (line) => `${line.kind} ${line.direction} ${line.amount}`
    ),
  }
}

describe('the mock bank statements', () => {
  it('come out ten minutes after the day in UTC, one day each', async () => {
    const { reference } = await submit('deposit', 120_50n)
    const ask = (afterSequence: number | null, now: Date) =>
      statements.nextStatement({ afterSequence, now })

    expect(await ask(null, at(3, 0, 9))).toBeNull()
    const first = await ask(null, at(3, 0, 10))
    expect(first).toMatchObject({
      sequence: 1,
      periodStart: at(2, 0),
      periodEnd: at(3, 0),
      opening: 0n,
      closing: 120_50n,
      lines: [
        {
          kind: 'deposit',
          direction: 'in',
          amount: 120_50n,
          providerReference: reference,
          bookedAt: new Date(at(2).getTime() + mockSettleSeconds() * 1000),
        },
      ],
    })
    // A day nothing happened on has its statement too
    expect(await ask(1, at(3, 12))).toBeNull()
    expect(await ask(1, at(9))).toMatchObject({
      sequence: 2,
      periodStart: at(3, 0),
      opening: 120_50n,
      closing: 120_50n,
      lines: [],
    })
  })

  it('come out even when the bank was handed nothing', async () => {
    expect(
      await statements.nextStatement({ afterSequence: null, now: at(2) })
    ).toBeNull()
    expect((await firstDay()).facts).toEqual([])
  })

  it('repeat a statement exactly, also when asked twice at once', async () => {
    await submit('deposit', 100_00n)
    const ask = () =>
      statements.nextStatement({ afterSequence: null, now: at(3) })
    const [one, two] = await Promise.all([ask(), ask()])
    expect(two).toEqual(one)
    // Something from that day turns up later: what is out stays out
    await submit('deposit', 55_00n, at(2, 11))
    expect(await ask()).toEqual(one)
  })

  it('refuse a question that goes past what came out', async () => {
    await expect(
      statements.nextStatement({ afterSequence: 4, now: at(9) })
    ).rejects.toBeInstanceOf(ProviderError)
  })

  it('book a returned transfer in and out', async () => {
    await submit('deposit', 250_13n)
    await submit('payout', 80_13n)
    const { facts, closing } = await firstDay()
    expect(facts.sort()).toEqual([
      'deposit in 25013',
      'payout out 8013',
      'return in 8013',
      'return out 25013',
    ])
    expect(closing).toBe(0n)
  })

  it('book a late return only once the bank has sent it', async () => {
    const { reference } = await submit('deposit', 600_14n)
    // The mock bank counts the return from the first `settled` it said
    const settled = new Date(at(2).getTime() + mockSettleSeconds() * 1000)
    await rails.getTransfer(reference, settled)
    expect((await firstDay()).facts).toEqual([
      'deposit in 60014',
      'return out 60014',
    ])
  })

  it.each([
    ['takes a fee from a deposit', 'deposit', 310_18n, ['deposit in 30918']],
    ['takes a fee on a payout', 'payout', 310_18n, ['payout out 31118']],
    ['takes no fee under 2.00', 'deposit', 1_18n, ['deposit in 118']],
    ['never books one', 'deposit', 50_19n, []],
    [
      'books one twice',
      'payout',
      50_21n,
      ['payout out 5021', 'payout out 5021'],
    ],
    ['books one without a reference', 'deposit', 50_22n, ['deposit in 5022']],
    ['books one a day later', 'deposit', 50_23n, []],
  ] as const)('%s', async (_, direction, amount, facts) => {
    await submit(direction, amount)
    const first = await firstDay()
    expect(first.facts).toEqual(facts)
    expect(new Set(first.lines.map((line) => line.id)).size).toBe(facts.length)
    if (amount === 50_22n) {
      expect(first.lines[0]).toMatchObject({
        providerReference: null,
        ourReference: null,
      })
    }
    const next = await statements.nextStatement({
      afterSequence: 1,
      now: at(4),
    })
    expect(next!.lines.map((line) => line.amount)).toEqual(
      amount === 50_23n ? [50_23n] : []
    )
  })

  it('leave out a transfer the bank refused or never took', async () => {
    await statements.nextStatement({ afterSequence: null, now: at(2) })
    await expect(submit('deposit', 10_15n)).rejects.toThrow()
    // Counts its failed tries in the same store
    await expect(submit('deposit', 10_16n)).rejects.toThrow()
    expect((await firstDay()).facts).toEqual([])
  })

  it('book the cash of a fill as the order rounds it', async () => {
    const { high } = priceBand('ACME')
    const { ref } = await broker.placeOrder({
      key: 'order-1',
      orderId: 'order-1',
      symbol: 'ACME',
      side: 'buy',
      type: 'limit',
      quantity: 1_333_333n,
      worstPrice: high,
      expiresAt: null,
      now: at(2),
    })
    const { fills } = await broker.getOrder(ref, at(3))
    const { lines } = await firstDay()
    expect(lines).toMatchObject([
      {
        kind: 'broker_settlement',
        direction: 'out',
        providerReference: fills[0].fillId,
        ourReference: 'order-1',
        amount: fillAmountFor({
          side: 'buy',
          symbol: 'ACME',
          fills,
          recorded: 0n,
        }),
      },
    ])
  })

  it('book a line of the sandbox on its day', async () => {
    const { id } = await statements.sandbox.addLine({
      direction: 'in',
      amount: 75_00n,
      bookedAt: at(2, 9),
      description: 'Credit',
    })
    const { lines } = await firstDay()
    expect(lines).toMatchObject([{ id, kind: 'other', amount: 75_00n }])
  })
})
