import { drizzle } from 'drizzle-orm/node-postgres'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { customerAccountCode } from '~domain/ledger/accounts'
import {
  sellFilled,
  sellLocked,
  withdrawalLocked,
  withdrawalSettled,
} from '~domain/ledger/templates'
import { chartMoments } from '~domain/market/history'
import { priceBand, simulatedPriceAt } from '~domain/market/walk'
import { withTx } from '~server/db/client'
import * as schema from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { balances, openCustomerAccount, post } from '~server/ledger'
import { priceChart } from '~server/orders/quotes'
import { applyBrokerOrder } from '~server/orders/progress'
import { lockOrder } from '~server/orders/store'
import { marketDataProvider } from '~server/providers/marketData'
import { clearScreened } from '~server/transfers/clear'
import { createWithdrawal } from '~server/transfers/create'
import {
  aboutOf,
  failTransfer,
  lockTransfer,
  moveTransfer,
} from '~server/transfers/moves'
import { createTestAuth } from '~test/setup/test-auth'
import {
  createTestCustomer,
  fundTestCustomer,
  fundTestShares,
} from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { onPostgres } from '~test/setup/test-ledger'
import { placeTestOrder } from '~test/setup/test-orders'

import { ownedChangesAfter, portfolioHistoryOf, portfolioOf } from './index'

// What the life of a customer does not show (the test of the route has
// that): clocks that differ, a run that was lost, a price that is not
// there, and an account that is large.

const HOUR = 3_600_000
const DAY = 24 * HOUR
const SHARE = 1_000_000n

let t: TestDb
/** The app's clock. */
const now = new Date('2026-05-04T09:00:00.000Z')
const system = { type: 'system' } as const
const ago = (ms: number) => new Date(now.getTime() - ms)

beforeAll(async () => {
  t = await createTestDb()
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: createTestAuth(t).adapter,
    now: () => now,
  })
})
afterEach(() => marketDataProvider.override(undefined))
afterAll(async () => {
  setRouteRuntime(undefined)
  await t?.close()
})

/**
 * Dates the journals of somebody that have no record to take a date from:
 * to the microsecond, as Postgres keeps it. Journals cannot be changed, so
 * the guard that says so is off for the moment.
 */
async function dateJournals(customerId: string, at: string) {
  const client = await t.pool.connect()
  try {
    await client.query('begin')
    await client.query('set local session_replication_role = replica')
    await client.query(
      `update ledger_journals j set posted_at = $2
         from ledger_entries e join ledger_accounts a on a.id = e.account_id
        where e.journal_id = j.id and a.code = $1`,
      [customerAccountCode(customerId), at]
    )
    await client.query('commit')
  } finally {
    client.release()
  }
}

/** Somebody who has had these dollars since a moment. */
async function customerSince(at: Date, cents: bigint) {
  const { id } = await createTestCustomer(t)
  await fundTestCustomer(t, id, cents)
  await dateJournals(id, at.toISOString())
  return id
}

/** A step of a plan, as `explain (analyze, format json)` writes it. */
interface PlanNode {
  'Relation Name'?: string
  'Index Name'?: string
  'Actual Rows': number
  'Actual Loops': number
  'Rows Removed by Filter'?: number
  Plans?: PlanNode[]
}

interface Scan {
  table: string
  /** Undefined when the whole table is read. */
  index?: string
  /** How many of its rows were met. */
  rows: number
}

/** The steps that read a table. */
function scansIn(node: PlanNode): Scan[] {
  const table = node['Relation Name']
  const rest = (node.Plans ?? []).flatMap(scansIn)
  if (!table) return rest
  const met = node['Actual Rows'] + (node['Rows Removed by Filter'] ?? 0)
  return [
    {
      table,
      // A bitmap scan has its index one step further down
      index: node['Index Name'] ?? node.Plans?.[0]?.['Index Name'],
      rows: met * node['Actual Loops'],
    },
    ...rest,
  ]
}

const totals = ({ points }: { points: { total: bigint }[] }) => [
  ...new Set(points.map(({ total }) => total)),
]

describe('clocks that differ', () => {
  it('counts what the balance has, whatever its date says', async () => {
    // The database dates a journal, and its clock is months ahead of the
    // app's here. So could be that of a broker, by a second
    const { id } = await createTestCustomer(t)
    await fundTestCustomer(t, id, 250_00n)

    const { total, dayAgo } = await portfolioOf(t.db, id, now)
    expect([total, dayAgo?.total]).toEqual([250_00n, 0n])
    const history = await portfolioHistoryOf(t.db, id, '1W', now)
    expect(history).toMatchObject({
      since: now,
      points: [{ at: now, total: 250_00n }],
      moneyIn: 250_00n,
      moneyOut: 0n,
      gain: 0n,
    })
  })

  it('counts a change once that shares its millisecond with the start', async () => {
    const { from } = chartMoments('1D', now)!
    const { id } = await createTestCustomer(t)
    await fundTestCustomer(t, id, 250_00n)
    // Half a millisecond after the first point, which only Postgres can say
    await dateJournals(id, from.toISOString().replace('Z', '500Z'))

    const history = await portfolioHistoryOf(t.db, id, '1D', now)
    expect(totals(history)).toEqual([250_00n])
    expect(history).toMatchObject({ since: null, moneyIn: 0n, gain: 0n })
  })

  it('counts a fill from when the broker made it, not from when it was heard of', async () => {
    const id = await customerSince(ago(9 * DAY), 1n)
    // An order of the day before, that is heard of again only now
    const price = priceBand('NOVA').low
    const order = await placeTestOrder(t, {
      now: ago(DAY),
      customerId: id,
      stuck: false,
    })
    await dateJournals(id, ago(8 * DAY).toISOString())
    const executedAt = ago(6 * HOUR)
    await withTx(t.db, async (tx) =>
      applyBrokerOrder(tx, (await lockOrder(tx, order.id))!, {
        ref: order.providerRef!,
        status: 'filled',
        reason: null,
        fills: [
          {
            fillId: 'one',
            quantity: SHARE,
            price,
            executedAt,
            settlesAt: executedAt,
          },
        ],
      })
    )

    const { points } = await portfolioHistoryOf(t.db, id, '1D', now)
    const [first] = points
    const before = points.findLast(({ at }) => at < executedAt)!
    const after = points.find(({ at }) => at >= executedAt)!
    expect(before.total).toBe(first.total)
    // The cent above for what it cost, the cent below for what it is worth
    const cost = (price + 99n) / 100n
    const worth = simulatedPriceAt('NOVA', after.at) / 100n
    expect(after.total).toBe(first.total - cost + worth)
  })
})

describe('a broker whose clock is behind', () => {
  it('sells nothing before it was ordered, and no total is below zero', async () => {
    // The dollars arrive a second after a step of the chart, the order comes
    // a second later, and the broker says that it was filled before both
    const step = chartMoments('1D', ago(HOUR))!.to
    const second = (n: number) => new Date(step.getTime() + n * 1000)
    const { id } = await createTestCustomer(t)
    const order = await placeTestOrder(t, {
      now: second(2),
      customerId: id,
      stuck: false,
    })
    await dateJournals(id, second(1).toISOString())
    await withTx(t.db, async (tx) =>
      applyBrokerOrder(tx, (await lockOrder(tx, order.id))!, {
        ref: order.providerRef!,
        status: 'filled',
        reason: null,
        fills: [
          {
            fillId: 'early',
            quantity: SHARE,
            price: priceBand('NOVA').low,
            executedAt: second(-1),
            settlesAt: second(-1),
          },
        ],
      })
    )
    const { since, points } = await portfolioHistoryOf(t.db, id, '1D', now)
    expect(since).toEqual(second(1))
    expect(points[0].at > step).toBe(true)
    expect(points.filter(({ total }) => total <= 0n)).toEqual([])
  })
})

describe('a withdrawal that a lost run settled, and that failed', () => {
  it('never left the chart, and is not money out or in', async () => {
    const id = await customerSince(ago(20 * DAY), 100_00n)
    const asked = ago(5 * DAY)
    const transfer = await withTx(t.db, async (tx) => {
      const { transfer: made } = await createWithdrawal(tx, {
        customerId: id,
        amount: 40_00n,
        fundingSourceId: 'fs_demo_checking',
        actor: system,
        now: asked,
      })
      await clearScreened(tx, made, {})
      return moveTransfer(tx, (await lockTransfer(tx, made.id))!, {
        to: 'submitted',
      })
    })
    // The settlement is in the ledger, and the transfer does not say so
    const settled = withdrawalSettled({
      transferId: transfer.id,
      customerId: id,
      asset: 'USD',
      amount: 40_00n,
    })
    await withTx(t.db, (tx) => post(tx, aboutOf(transfer), settled))
    // Until it is known, the money is gone
    expect((await portfolioOf(t.db, id, now)).total).toBe(60_00n)

    await withTx(t.db, async (tx) =>
      failTransfer(tx, (await lockTransfer(tx, transfer.id))!, {
        to: 'failed',
        reason: 'PROVIDER_FAILED',
        now: ago(4 * DAY),
      })
    )
    const history = await portfolioHistoryOf(t.db, id, '1M', now)
    expect(totals(history)).toEqual([100_00n])
    expect(history).toMatchObject({ moneyIn: 100_00n, moneyOut: 0n, gain: 0n })
    const week = await portfolioHistoryOf(t.db, id, '1W', now)
    expect(totals(week)).toEqual([100_00n])
    expect(week).toMatchObject({ moneyIn: 0n, moneyOut: 0n, gain: 0n })
  })
})

describe('an account with nothing in it', () => {
  it('has no line when nothing ever came in, also with a deposit on its way', async () => {
    const { id } = await createTestCustomer(t)
    expect(await portfolioHistoryOf(t.db, id, '1W', now)).toEqual({
      range: '1W',
      since: null,
      points: [],
      moneyIn: 0n,
      moneyOut: 0n,
      gain: 0n,
    })
    expect(await portfolioOf(t.db, id, now)).toMatchObject({
      positions: [],
      total: 0n,
    })
  })

  it('has a line at zero when everything left before the range', async () => {
    const id = await customerSince(ago(80 * DAY), 75_00n)
    const about = { type: 'transfer', id: crypto.randomUUID() } as const
    const left = {
      transferId: about.id,
      customerId: id,
      asset: 'USD',
      amount: 75_00n,
    } as const
    await withTx(t.db, (tx) =>
      post(tx, about, withdrawalLocked(left), withdrawalSettled(left))
    )
    await dateJournals(id, ago(70 * DAY).toISOString())

    const week = await portfolioHistoryOf(t.db, id, '1W', now)
    expect(week.points.length).toBeGreaterThan(100)
    expect(totals(week)).toEqual([0n])
    expect(week).toMatchObject({ since: null, moneyIn: 0n, moneyOut: 0n })
  })
})

describe('without a price', () => {
  const noPrice = () => Promise.reject(new Error('The market is silent'))
  const silence = () =>
    marketDataProvider.override({
      quoteOf: noPrice,
      quotesOf: noPrice,
      historyOf: noPrice,
    })

  it('does not show a part of a total, and draws no line', async () => {
    const { id } = await createTestCustomer(t)
    await fundTestShares(t, id, 2n * SHARE)
    await fundTestCustomer(t, id, 30_00n)
    silence()
    const { total, dayAgo, positions } = await portfolioOf(t.db, id, now)
    expect([total, dayAgo]).toEqual([null, null])
    expect(positions.map(({ asset, value }) => [asset, value])).toEqual([
      ['USD', 30_00n],
      ['NOVA', null],
    ])
    await expect(portfolioHistoryOf(t.db, id, '1W', now)).rejects.toMatchObject(
      { code: 'PRICE_UNAVAILABLE' }
    )
  })

  it('still shows a total that needs none, and not its change over the day', async () => {
    const { id } = await createTestCustomer(t)
    await fundTestShares(t, id, 2n * SHARE)
    await dateJournals(id, ago(9 * DAY).toISOString())
    // All of them sold an hour ago, for 80.00 dollars
    const fillId = crypto.randomUUID()
    const sold = {
      customerId: id,
      symbol: 'NOVA',
      quantity: 2n * SHARE,
    } as const
    await withTx(t.db, (tx) =>
      post(
        tx,
        { type: 'order', id: fillId },
        sellLocked({ ...sold, orderId: fillId }),
        sellFilled({ ...sold, fillId, amount: 80_00n })
      )
    )
    expect((await portfolioOf(t.db, id, now)).dayAgo).not.toBeNull()
    silence()
    expect(await portfolioOf(t.db, id, now)).toMatchObject({
      total: 80_00n,
      dayAgo: null,
    })
    // The line of the day needs what the shares were worth
    await expect(portfolioHistoryOf(t.db, id, '1D', now)).rejects.toMatchObject(
      { code: 'PRICE_UNAVAILABLE' }
    )
  })

  it('needs no price where there never was a share', async () => {
    const id = await customerSince(ago(9 * DAY), 30_00n)
    silence()
    expect(totals(await portfolioHistoryOf(t.db, id, '1W', now))).toEqual([
      30_00n,
    ])
    expect(await portfolioOf(t.db, id, now)).toMatchObject({
      total: 30_00n,
      dayAgo: { total: 30_00n },
    })
  })
})

describe('the line of a total', () => {
  it.each(['1D', '1W', '1M', '3M'] as const)(
    'ends at the total that stands beside it, over %s',
    async (range) => {
      const { id } = await createTestCustomer(t)
      await fundTestShares(t, id, 500n * SHARE)
      await dateJournals(id, ago(100 * DAY).toISOString())
      // Between two steps of the chart, when the price is another one
      const at = new Date(now.getTime() + 7 * 60_000 + 33_000)
      const { total } = await portfolioOf(t.db, id, at)
      expect(total).toBe((500n * simulatedPriceAt('NOVA', at)) / 100n)
      const { points, since } = await portfolioHistoryOf(t.db, id, range, at)
      expect(since).toBeNull()
      expect(points.at(-1)).toEqual({ at, total })
      expect(points.at(-2)!.total).not.toBe(total)
      // And each of the others is at the price of its own moment
      for (const point of points) {
        expect(point.total).toBe(
          (500n * simulatedPriceAt('NOVA', point.at)) / 100n
        )
      }
    }
  )
})

describe('the chart of a share', () => {
  it.each(['1D', '1W', '1M', '3M'] as const)(
    'ends at the price of now, over %s',
    async (range) => {
      const chart = await priceChart('ACME', range, now)
      expect(chart.at(-1)).toEqual({
        at: now,
        price: simulatedPriceAt('ACME', now),
      })
      expect(chart.length).toBeGreaterThan(100)
      // Oldest first, and each point the price of its own moment
      for (const [index, { at, price }] of chart.entries()) {
        if (index > 0) expect(at > chart[index - 1].at).toBe(true)
        expect(price).toBe(simulatedPriceAt('ACME', at))
      }
    }
  )
})

describe.runIf(onPostgres)('a customer with 10,000 entries', () => {
  const DEPOSITS = 3_334
  const CENTS = 100n
  let large: string

  /**
   * Deposits of a dollar that arrived one after the other over 80 days,
   * for one customer. Written at once, past the guards of the ledger.
   */
  async function manyDeposits(customerId: string, count: number) {
    const client = await t.pool.connect()
    try {
      await client.query('begin')
      await client.query('set local session_replication_role = replica')
      await client.query(
        `create temp table made on commit drop as
           select gen_random_uuid() as id, gen_random_uuid() as journal_a,
                  gen_random_uuid() as journal_b,
                  $2::timestamptz - n * ($3::int / $1::int) * interval '1 second' as at
             from generate_series(1, $1::int) n`,
        [count, now.toISOString(), (80 * DAY) / 1000]
      )
      await client.query(
        `insert into transfers (id, customer_id, kind, rail, asset, amount,
             state, funding_source_id, created_at, updated_at, completed_at,
             settled_at)
         select id, $1, 'deposit', 'bank', 'USD', $2, 'settled',
             'fs_demo_checking', at, at, at, at from made`,
        [customerId, CENTS.toString()]
      )
      await client.query(
        `insert into ledger_journals (id, kind, reference, uniq_hash)
         select journal_a, 'deposit.initiated', id::text,
             encode(sha256(journal_a::text::bytea), 'hex') from made
         union all
         select journal_b, 'deposit.settled', id::text,
             encode(sha256(journal_b::text::bytea), 'hex') from made`
      )
      await client.query(
        `insert into ledger_entries (journal_id, account_id, asset, bucket, direction, amount)
         select journal_a, a.id, 'USD', 'pending', 'credit', $2::numeric
           from made, ledger_accounts a where a.code = $1
         union all
         select journal_b, a.id, 'USD', 'pending', 'debit', $2::numeric
           from made, ledger_accounts a where a.code = $1
         union all
         select journal_b, a.id, 'USD', 'available', 'credit', $2::numeric
           from made, ledger_accounts a where a.code = $1`,
        [customerAccountCode(customerId), CENTS.toString()]
      )
      await client.query(
        `insert into ledger_balances (account_id, asset, bucket, account_kind, allow_negative, amount)
         select a.id, 'USD', 'available', a.kind, a.allow_negative, $2::numeric
           from ledger_accounts a where a.code = $1`,
        [customerAccountCode(customerId), (BigInt(count) * CENTS).toString()]
      )
      await client.query('commit')
    } finally {
      client.release()
    }
  }

  beforeAll(async () => {
    large = (await createTestCustomer(t)).id
    await openCustomerAccount(t.db, large)
    await manyDeposits(large, DEPOSITS)
    // Everybody else, ten times as much
    for (let other = 0; other < 10; other += 1) {
      const { id } = await createTestCustomer(t)
      await openCustomerAccount(t.db, id)
      await manyDeposits(id, DEPOSITS)
    }
    await t.pool.query('analyze')
  })

  /** Which rows Postgres meets when it reads the changes of this customer. */
  async function scansFor(setting: string) {
    const sent: { query: string; params: unknown[] }[] = []
    const db = drizzle(t.pool, {
      schema,
      logger: {
        logQuery: (query, params) => void sent.push({ query, params }),
      },
    })
    await ownedChangesAfter(db, large, { after: ago(7 * DAY), now })
    expect(sent).toHaveLength(1)
    const client = await t.pool.connect()
    try {
      await client.query('begin')
      await client.query(setting)
      const { rows } = await client.query<{
        'QUERY PLAN': [{ Plan: PlanNode }]
      }>(`explain (analyze, format json) ${sent[0].query}`, sent[0].params)
      return scansIn(rows[0]['QUERY PLAN'][0].Plan)
    } finally {
      await client.query('rollback')
      client.release()
    }
  }

  it('is read through the index on its account, and no other customer is', async () => {
    const scans = await scansFor('select 1')
    const of = (table: string) => scans.filter((scan) => scan.table === table)
    // The three tables that grow with every customer. One entry of each
    // deposit counts, and it has one journal and one transfer
    expect(of('ledger_entries')).toEqual([
      {
        table: 'ledger_entries',
        index: 'ledger_entries_account_idx',
        rows: DEPOSITS,
      },
    ])
    expect(of('ledger_journals')).toEqual([
      {
        table: 'ledger_journals',
        index: 'ledger_journals_pkey',
        rows: DEPOSITS,
      },
    ])
    expect(of('transfers')).toEqual([
      { table: 'transfers', index: 'transfers_pkey', rows: DEPOSITS },
    ])
  })

  it('has an index for each of the other tables, once they are large', async () => {
    // Almost empty here, where reading the whole of them is cheaper
    const scans = await scansFor('set local enable_seqscan = off')
    for (const { table, index, rows } of scans) {
      expect(index, table).toBeDefined()
      expect(rows, table).toBeLessThanOrEqual(DEPOSITS)
    }
    expect(scans.map(({ table }) => table).toSorted()).toEqual([
      'conversions',
      'ledger_accounts',
      'ledger_entries',
      'ledger_journals',
      'order_fills',
      'orders',
      'transfers',
    ])
  })

  it('has the right total at every point', async () => {
    const [{ amount }] = await balances(t.db, customerAccountCode(large))
    expect(amount).toBe(BigInt(DEPOSITS) * CENTS)
    const { points, gain } = await portfolioHistoryOf(t.db, large, '3M', now)
    expect(gain).toBe(0n)
    expect(points.at(-1)!.total).toBe(amount)
    const step = Math.floor((80 * DAY) / 1000 / DEPOSITS) * 1000
    for (const { at, total } of points) {
      // The first of them arrived one step ago, the last 80 days
      const later = BigInt(Math.ceil((now.getTime() - at.getTime()) / step) - 1)
      const expected = BigInt(DEPOSITS) - (later > 0n ? later : 0n)
      expect(total, at.toISOString()).toBe(expected * CENTS)
    }
  })
})
