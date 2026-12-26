import { eq, sql } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import type { Journal } from '~domain/ledger/journal'
import { buyLocked } from '~domain/ledger/templates'
import { createMockIssuer, issuerProvider } from '~server/providers/issuer'
import { requestConversion } from '~server/conversions/create'
import { withTx, type Tx } from '~server/db/client'
import {
  auditLog,
  conversions,
  ledgerJournals,
  orders,
  outboxEvents,
  stateTransitions,
  transfers,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { placeOrder } from '~server/orders/place'
import { brokerProvider, createMockBroker } from '~server/providers/broker'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import { runBackgroundWork } from '~server/work/run'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { aboutOf, onPostgres, storeOfRun } from '~test/setup/test-ledger'

import { customerBalances } from './balances'
import { JournalNotNewError } from './errors'
import { health } from './health'
import type { LedgerPort } from './port'

// A commit point is one transaction that takes a record from one state
// to the next. The flows post once at each, with every journal of the
// step, and a request posts its lock as the last thing it writes. The
// ledger's post is the real one here, with a watch around it.

const watch = vi.hoisted(() => ({
  /** Every post: the transaction it ran in and the journals it was given. */
  posts: [] as { transaction: string; kinds: string[] }[],
  before: null as
    null | ((tx: Tx, journals: readonly Journal[]) => Promise<void>),
  after: null as null | (() => void),
}))
vi.mock('./store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./store')>()
  const { sql: raw } = await import('drizzle-orm')
  const post: LedgerPort['post'] = async (tx, about, ...journals) => {
    const { rows } = await tx.execute<{ id: string }>(
      raw`SELECT pg_current_xact_id()::text AS id`
    )
    watch.posts.push({
      transaction: rows[0].id,
      kinds: journals.map((journal) => journal.kind),
    })
    await watch.before?.(tx, journals)
    const results = await actual.ledger.post(tx, about, ...journals)
    watch.after?.()
    return results
  }
  return { ledger: { ...actual.ledger, post } }
})

const DELAY_SECONDS = 20

let t: TestDb
let clock = new Date('2026-05-04T09:00:00.000Z')

beforeAll(async () => {
  t = await createTestDb()
  setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => clock })
  const delaySeconds = () => DELAY_SECONDS
  brokerProvider.override(createMockBroker({ delaySeconds }))
  issuerProvider.override(createMockIssuer({ delaySeconds }))
})

afterAll(async () => {
  brokerProvider.override(undefined)
  issuerProvider.override(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  watch.posts = []
})

afterEach(async () => {
  watch.before = null
  watch.after = null
  expect((await health(t.db)).ok).toBe(true)
})

/** Background work until everything asked for has had time to end. */
async function drive() {
  for (let round = 0; round < 6; round += 1) {
    await runBackgroundWork(t.db, {
      budgetMs: 10_000,
      workerId: `test:${crypto.randomUUID()}`,
      now: () => clock,
    })
    clock = new Date(clock.getTime() + 60_000)
  }
}

const actor = { type: 'system' } as const
const trigger = 'manual' as const

type Make = (tx: Tx, customerId: string) => Promise<{ id: string }>

const withdrawal =
  (amount = 40_00n): Make =>
  async (tx, customerId) =>
    (
      await createWithdrawal(tx, {
        customerId,
        amount,
        fundingSourceId: 'fs_demo_savings',
        actor,
        now: clock,
      })
    ).transfer

const deposit =
  (amount = 40_00n): Make =>
  async (tx, customerId) =>
    (
      await createDeposit(tx, {
        customerId,
        amount,
        fundingSourceId: 'fs_demo_checking',
        actor,
        now: clock,
      })
    ).transfer

const buy: Make = (tx, customerId) =>
  placeOrder(tx, {
    customerId,
    symbol: 'NOVA',
    side: 'buy',
    type: 'market',
    quantity: 1_000_000n,
    limitPrice: null,
    now: clock,
    actor,
    trigger,
  })

const mint =
  (usdAmount = 40_00n): Make =>
  (tx, customerId) =>
    requestConversion(tx, {
      customerId,
      direction: 'mint',
      usdAmount,
      now: clock,
      actor,
      trigger,
    })

describe('every commit point', () => {
  it.each<[string, Make, string[][]]>([
    [
      'a withdrawal that is paid out',
      withdrawal(),
      // Cleared for the payout: a decision that moves nothing
      // Sent to the bank and taken by it: two moves with no journals
      [['withdrawal.locked'], [], [], ['withdrawal.settled']],
    ],
    [
      // The mock bank sends an amount that ends in 14 back after it settled
      'a withdrawal that comes back',
      withdrawal(40_14n),
      [
        ['withdrawal.locked'],
        [],
        [],
        ['withdrawal.settled'],
        ['withdrawal.settled.reverted', 'withdrawal.locked.reverted'],
      ],
    ],
    [
      'a deposit that comes back',
      deposit(40_14n),
      [
        ['deposit.initiated'],
        ['deposit.settled'],
        ['deposit.settled.reverted', 'deposit.initiated.reverted'],
      ],
    ],
    [
      'an order, its fill and what is left of its lock',
      buy,
      [
        ['trade.buy.locked'],
        [],
        ['trade.buy.filled', 'trade.settled', 'trade.buy.released'],
      ],
    ],
    [
      'a conversion',
      mint(),
      [
        ['conversion.mint.locked'],
        ['conversion.mint.reserved', 'conversion.mint.submitted'],
        ['conversion.mint.confirmed'],
      ],
    ],
    [
      // The mock issuer fails an amount that ends in 66 on chain
      'a conversion that fails on chain',
      mint(40_66n),
      [
        ['conversion.mint.locked'],
        ['conversion.mint.reserved', 'conversion.mint.submitted'],
        [
          'conversion.mint.submitted.reverted',
          'conversion.mint.reserved.reverted',
          'conversion.mint.locked.reverted',
        ],
      ],
    ],
  ])('posts once, with all its journals: %s', async (_, make, expected) => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 1_000_00n)
    watch.posts = []

    await withTx(t.db, (tx) => make(tx, customer.id))
    await drive()

    expect(watch.posts.map((post) => post.kinds)).toEqual(expected)
    // No transaction of a flow posts a second time
    const transactions = watch.posts.map((post) => post.transaction)
    expect(new Set(transactions).size).toBe(transactions.length)
  })
})

describe.each([
  ['a withdrawal', withdrawal(), transfers],
  ['an order', buy, orders],
  ['a conversion', mint(), conversions],
] as const)('the lock of %s', (_, make, table) => {
  /** What is written of the record that `reference` names. */
  async function writtenOf(db: TestDb['db'] | Tx, reference: string) {
    const count = async (query: Promise<unknown[]>) => (await query).length
    return {
      record: await count(
        db.select().from(table).where(eq(table.id, reference))
      ),
      transitions: await count(
        db
          .select()
          .from(stateTransitions)
          .where(eq(stateTransitions.aggregateId, reference))
      ),
      audit: await count(
        db.select().from(auditLog).where(eq(auditLog.entityId, reference))
      ),
      events: await count(
        db
          .select()
          .from(outboxEvents)
          .where(eq(outboxEvents.aggregateId, reference))
      ),
      journals: await count(
        db
          .select()
          .from(ledgerJournals)
          .where(eq(ledgerJournals.reference, reference))
      ),
    }
  }

  it('is posted once everything else is written', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 1_000_00n)
    let before: unknown
    watch.before = async (tx, [lock]) => {
      before = await writtenOf(tx, lock.reference)
    }

    const { id } = await withTx(t.db, (tx) => make(tx, customer.id))

    const all = { record: 1, transitions: 1, audit: 1, events: 1 }
    expect(before).toEqual({ ...all, journals: 0 })
    // And nothing was added after it
    expect(await writtenOf(t.db, id)).toEqual({ ...all, journals: 1 })
  })

  it('is refused when it is in the ledger already, with no record', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 1_000_00n)
    const store = await storeOfRun()
    watch.before = async (_tx, journals) => {
      await withTx(t.db, (tx) =>
        store.post(tx, aboutOf(journals[0]), ...journals)
      )
    }
    await expect(withTx(t.db, (tx) => make(tx, customer.id))).rejects.toThrow(
      JournalNotNewError
    )
  })

  it.each([
    // TigerBeetle keeps the lock of a request that fails after it. The walk
    // with lost commits is about that (walk.integration.test.ts)
    ...(onPostgres
      ? ([['fails', () => new Error('after the lock')]] as const)
      : []),
    ['is refused', null],
  ] as const)(
    'leaves nothing behind when it %s, in a transaction that goes on',
    async (_how, failure) => {
      const customer = await createTestCustomer(t)
      const cents = 1_000_00n
      await fundTestCustomer(t, customer.id, cents)
      const store = await storeOfRun()
      let held = await customerBalances(t.db, customer.id)
      let reference = ''
      watch.before = async (_tx, [lock]) => {
        reference = lock.reference
        if (failure) return
        // Something else takes the money at the last moment, after every
        // check of the request, so it is the ledger that refuses
        const taken = buyLocked({
          orderId: crypto.randomUUID(),
          customerId: customer.id,
          amount: cents,
        })
        await withTx(t.db, (tx) => store.post(tx, aboutOf(taken), taken))
        held = await customerBalances(t.db, customer.id)
      }
      watch.after = () => {
        if (failure) throw failure()
      }

      await withTx(t.db, async (tx) => {
        await expect(make(tx, customer.id)).rejects.toThrow()
        // The transaction still works, and commits
        await tx.execute(sql`SELECT 1`)
      })

      expect(reference).not.toBe('')
      expect(await writtenOf(t.db, reference)).toEqual({
        record: 0,
        transitions: 0,
        audit: 0,
        events: 0,
        journals: 0,
      })
      expect(await customerBalances(t.db, customer.id)).toEqual(held)
    }
  )
})
