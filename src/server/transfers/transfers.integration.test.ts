import { and, eq, isNotNull, sql } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest'

import { screeningEvent } from '~domain/compliance/screening'
import { checksumAddress } from '~domain/transfers/destinations'
import { statusDueEvent } from '~domain/transfers/events'
import { customerAccountCode } from '~domain/ledger/accounts'
import {
  depositInitiated,
  depositSettled,
  buyFilled,
  buyLocked,
  sellFilled,
  sellLocked,
  tradeSettled,
  mintAccepted,
  mintConfirmed,
  mintLocked,
} from '~domain/ledger/templates'
import {
  DEFAULT_MAX_ATTEMPTS,
  handlerPausedSwitch,
} from '~domain/outbox/events'
import { InvalidTransitionError } from '~domain/shared/state-machine'
import { failureCodeOf } from '~domain/transfers/failure'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import {
  DEMO_BANK_RETURN_WINDOW_HOURS,
  MAX_STATUS_CHECKS,
} from '~domain/transfers/schedule'
import { overrideScreening } from '~server/compliance/screening'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import { isIdempotencyKeyViolation } from '~server/db/errors'
import {
  auditLog,
  customers,
  ledgerJournals,
  mockProviderRecords,
  outboxEvents,
  transfers,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { balanceOf, customerBalances, health } from '~server/ledger'
import { append } from '~server/outbox/append'
import {
  createHandlerRegistry,
  type OutboxEvent,
} from '~server/outbox/handlers'
import { requeueDead } from '~server/outbox/requeue'
import { ProviderError } from '~server/providers/errors'
import { custodyProvider } from '~server/providers/custody'
import { railsProvider } from '~server/providers/rails'
import { setSwitch } from '~server/system/switches'
import { timelineOf } from '~server/transitions/record'
import { runBackgroundWork } from '~server/work/run'
import {
  buyTestShares,
  createTestCustomer,
  fundTestCustomer,
} from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  customersBelowZero,
  postJournals as post,
} from '~test/setup/test-ledger'
import { OWN_WALLET } from '~test/setup/test-transfer'

import {
  createDeposit,
  createWithdrawal,
  type CreateTransferResult,
} from './create'
import { addDestination, removeDestination } from './destinations'
import { providerOf } from './provider'
import {
  onScreeningDecided,
  onScreeningReleased,
  onTransferCreated,
  registerTransferHandlers,
} from './handlers'
import {
  lockTransfer,
  parkTransfer,
  unparkTransfer,
  type Transfer,
} from './moves'
import { stuckTransfers } from './sweepers'
import {
  isMovingByItself,
  isTransferClosed,
  transferDetail,
  transferTimeline,
  transferView,
  transferViews,
} from './read'

// A deposit and a withdrawal from the request to the end, through the
// real outbox, the real sweepers and the mock bank. The app's clock is
// moved by hand. Whether a transfer is due is decided on that clock, and
// whether an outbox event is due on the database's, so a test makes a
// transfer's waits due by setting each to the now of its own clock.

let t: TestDb
let clock = new Date('2026-03-01T10:00:00.000Z')

beforeAll(async () => {
  t = await createTestDb({ poolMax: 20 })
  setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => clock })
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  overrideScreening(undefined)
  railsProvider.override(undefined)
  custodyProvider.override(undefined)
})

/** Nothing out of balance, and no customer below zero. */
async function expectLedgerHealthy() {
  const report = await health(t.db)
  expect(report).toMatchObject({
    ok: true,
    assetImbalances: [],
    unbalancedJournals: [],
    balanceMismatches: [],
  })
  expect(await customersBelowZero(t)).toEqual([])
}

// After every scenario
afterEach(expectLedgerHealthy)

/**
 * Runs a scenario in a database of its own, with the clock and the
 * helpers of this file. The rest of the file shares one database, where
 * the platform's bank holds what every earlier scenario left in it.
 */
async function inDatabaseOfItsOwn(scenario: () => Promise<void>) {
  const shared = t
  t = await createTestDb()
  setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => clock })
  try {
    await scenario()
    await expectLedgerHealthy()
  } finally {
    await t.close()
    t = shared
    setRouteRuntime({ databaseConfigured: true, db: t.db, now: () => clock })
  }
}

const jordan = { type: 'user', id: 'user_jordan' } as const

const advance = (seconds: number) => {
  clock = new Date(clock.getTime() + seconds * 1000)
}

/** One run of background work, as a kick or the tick would start it. */
const work = () =>
  runBackgroundWork(t.db, {
    budgetMs: 20_000,
    workerId: `test:${crypto.randomUUID()}`,
  })

/** Makes what a transfer waits for due now: its next check and its retries. */
async function makeDue(transferId: string) {
  await t.db
    .update(transfers)
    .set({ nextAttemptAt: clock })
    .where(
      and(eq(transfers.id, transferId), isNotNull(transfers.nextAttemptAt))
    )
  await t.db
    .update(outboxEvents)
    .set({ nextAttemptAt: sql`now()` })
    .where(
      and(
        eq(outboxEvents.aggregateId, transferId),
        eq(outboxEvents.status, 'pending')
      )
    )
}

const transfersOf = (customerId: string) =>
  t.db.select().from(transfers).where(eq(transfers.customerId, customerId))

const rowOf = async (transferId: string): Promise<Transfer> =>
  (await t.db.select().from(transfers).where(eq(transfers.id, transferId)))[0]

/**
 * Runs background work, moves the clock and makes the transfer's waits
 * due, until the transfer is where the test wants it.
 */
async function driveUntil(
  transferId: string,
  done: (transfer: Transfer) => boolean,
  rounds = 40
): Promise<Transfer> {
  for (let round = 0; round < rounds; round += 1) {
    await work()
    const transfer = await rowOf(transferId)
    if (done(transfer)) return transfer
    advance(30)
    await makeDue(transferId)
  }
  const transfer = await rowOf(transferId)
  throw new Error(
    `Transfer ${transferId} is still ${transfer.state} after ${rounds} rounds`
  )
}

const inState = (state: string) => (transfer: Transfer) =>
  transfer.state === state

async function usdOf(customerId: string) {
  const usd = (await customerBalances(t.db, customerId)).find(
    (balance) => balance.asset.code === 'USD'
  )
  return {
    available: usd?.available ?? 0n,
    pending: usd?.pending ?? 0n,
    locked: usd?.locked ?? 0n,
  }
}

const journalsOf = async (transferId: string) =>
  (
    await t.db
      .select({ kind: ledgerJournals.kind })
      .from(ledgerJournals)
      .where(eq(ledgerJournals.reference, transferId))
      .orderBy(ledgerJournals.postedAt, ledgerJournals.kind)
  ).map((row) => row.kind)

// The transfer's own events. What other systems are told about it is
// an announcement of its own (src/server/integrations)
const eventsOf = (transferId: string) =>
  t.db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.aggregateType, 'transfer'),
        eq(outboxEvents.aggregateId, transferId)
      )
    )
    .orderBy(outboxEvents.id)

async function deposit(customerId: string, cents: bigint) {
  const { transfer } = await withTx(t.db, (tx) =>
    createDeposit(tx, {
      customerId,
      amount: cents,
      fundingSourceId: 'fs_demo_checking',
      actor: jordan,
      now: clock,
    })
  )
  return transfer
}

async function withdraw(customerId: string, cents: bigint) {
  const { transfer } = await withTx(t.db, (tx) =>
    createWithdrawal(tx, {
      customerId,
      amount: cents,
      fundingSourceId: 'fs_demo_savings',
      actor: jordan,
      now: clock,
    })
  )
  return transfer
}

/** Screening holds every withdrawal under the hold id given. */
function holdEverything(holdId: string) {
  overrideScreening(async () => ({
    outcome: 'hold',
    holdId,
    reason: 'SCREENING_TEST_HOLD',
  }))
}

const decide = (
  transferId: string,
  holdId: string,
  resolution: 'released' | 'rejected'
) =>
  append(
    t.db,
    screeningEvent({
      subject: { type: 'transfer', id: transferId },
      holdId,
      resolution,
    })
  )

const lastMoveOf = async (transferId: string) =>
  (await timelineOf(t.db, 'transfer', transferId)).at(-1)

/** A bank that answers every status check with `answer`. */
const bankSays = (answer: { status: 'returned' | 'failed'; reason: string }) =>
  railsProvider.override({
    submitDeposit: () => Promise.reject(new Error('not called')),
    submitPayout: () => Promise.reject(new Error('not called')),
    getTransfer: async (reference) => ({ reference, ...answer }),
  })

describe('a deposit', () => {
  it('is created with nothing posted, shows as pending once the bank takes it, and settles', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 250_00n)

    expect(created).toMatchObject({
      kind: 'deposit',
      rail: 'bank',
      asset: 'USD',
      state: 'created',
      attempt: 0,
    })
    expect(await journalsOf(created.id)).toEqual([])
    expect(transferView(created).state).toBe('processing')

    await work()
    const submitted = await rowOf(created.id)
    expect(submitted.state).toBe('submitted')
    expect(submitted.providerReference).toMatch(/^mock_rails_/)
    expect(await usdOf(customer.id)).toEqual({
      available: 0n,
      pending: 250_00n,
      locked: 0n,
    })

    // Asked before the bank is done: on its way, and still not spendable
    await makeDue(created.id)
    await work() // the sweeper queues the first check
    await work() // its handler asks the bank
    const pending = await rowOf(created.id)
    expect(pending).toMatchObject({ state: 'pending', attempt: 1 })
    expect((await usdOf(customer.id)).available).toBe(0n)

    const settled = await driveUntil(created.id, inState('settled'))
    expect(settled.completedAt).not.toBeNull()
    expect(await usdOf(customer.id)).toEqual({
      available: 250_00n,
      pending: 0n,
      locked: 0n,
    })
    expect(await journalsOf(created.id)).toEqual([
      'deposit.initiated',
      'deposit.settled',
    ])
    expect(transferView(settled)).toMatchObject({
      state: 'completed',
      final: true,
      amount: '250.00',
      failureCode: null,
    })

    // The timeline tells the story in the customer's words
    const timeline = await transferTimeline(t.db, settled)
    expect(timeline.map((entry) => entry.title)).toEqual([
      'Deposit requested',
      'Requested from your bank',
      'Your bank is moving the money',
      'Money arrived',
    ])
  })

  /** Sets the app's clock to `seconds` after `from`. */
  const setClock = (from: Date, seconds: number) => {
    clock = new Date(from.getTime() + seconds * 1000)
  }

  /** The checks for a return queued for a transfer so far. */
  const checksOf = async (transferId: string) =>
    (await eventsOf(transferId)).filter(
      (event) => event.type === 'transfer.status_due'
    ).length

  // The tests run with the mock bank, so the window is the demo's
  const WINDOW_SECONDS = DEMO_BANK_RETURN_WINDOW_HOURS * 3600

  it('asks about a settled deposit every 30 seconds at first, then at the end of its return window, and then stops', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 40_00n)
    const settled = await driveUntil(created.id, inState('settled'))
    const settledAt = settled.completedAt!
    expect(settled.nextAttemptAt).toEqual(
      new Date(settledAt.getTime() + 30_000)
    )

    // Past the first five minutes, the next check waits for the end
    setClock(settledAt, 360)
    await makeDue(created.id)
    await work() // the sweeper queues a check
    await work() // its handler asks the bank
    const watched = await rowOf(created.id)
    expect(watched.state).toBe('settled')
    expect(watched.nextAttemptAt).toEqual(
      new Date(settledAt.getTime() + WINDOW_SECONDS * 1000)
    )

    // At the end of the window the bank is asked one last time
    setClock(settledAt, WINDOW_SECONDS)
    const before = await checksOf(created.id)
    await work()
    await work()
    expect(await rowOf(created.id)).toMatchObject({
      state: 'settled',
      nextAttemptAt: null,
    })
    expect(await checksOf(created.id)).toBe(before + 1)

    advance(3600)
    await work()
    expect(await checksOf(created.id)).toBe(before + 1)
  })

  it('keeps a reader kicking background work while a settled deposit is in its return window', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 41_00n)
    expect(isMovingByItself(created)).toBe(true)
    const settled = await driveUntil(created.id, inState('settled'))
    // A return can still come, and only background work books it
    expect(isMovingByItself(settled)).toBe(true)

    setClock(settled.completedAt!, WINDOW_SECONDS)
    await work()
    await work()
    const done = await rowOf(created.id)
    expect(done.nextAttemptAt).toBeNull()
    expect(isMovingByItself(done)).toBe(false)
  })

  it('books a return that comes late in the window', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 45_00n)
    const settled = await driveUntil(created.id, inState('settled'))
    const settledAt = settled.completedAt!
    setClock(settledAt, 360)
    await makeDue(created.id)
    await work()
    await work()

    // The bank takes it back 50 minutes after it settled
    bankSays({ status: 'returned', reason: 'RETURNED_BY_BANK' })
    setClock(settledAt, 50 * 60)
    await work()
    expect((await rowOf(created.id)).state).toBe('settled')

    // and the check at the end of the window books it
    setClock(settledAt, WINDOW_SECONDS)
    await work()
    await work()
    expect((await rowOf(created.id)).state).toBe('returned')
    expect(await usdOf(customer.id)).toEqual({
      available: 0n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('books a late return after the customer traded and withdrew part of a gain, because the bank holds it', async () => {
    // In a database of its own, so the bank holds only what this test
    // put there and its floor is the one this test reaches
    await inDatabaseOfItsOwn(async () => {
      const customer = await createTestCustomer(t)
      const created = await deposit(customer.id, 100_00n)
      const settled = await driveUntil(created.id, inState('settled'))

      // Buy one share at 100.00 and sell it at 150.00, each fill
      // settled at once, as the mock broker does
      const customerId = customer.id
      const [bought, sold] = [crypto.randomUUID(), crypto.randomUUID()]
      const buy = {
        orderId: crypto.randomUUID(),
        customerId,
        amount: 100_00n,
      }
      const sell = {
        orderId: crypto.randomUUID(),
        customerId,
        symbol: 'ACME' as const,
        quantity: 1_000_000n,
      }
      const fillOf = (fillId: string, amount: bigint) => ({
        fillId,
        customerId,
        symbol: 'ACME' as const,
        quantity: 1_000_000n,
        amount,
      })
      await withTx(t.db, async (tx) => {
        await post(tx, buyLocked(buy))
        await post(tx, buyFilled(fillOf(bought, 100_00n)))
        await post(
          tx,
          tradeSettled({ fillId: bought, side: 'buy', amount: 100_00n })
        )
        await post(tx, sellLocked(sell))
        await post(tx, sellFilled(fillOf(sold, 150_00n)))
        await post(
          tx,
          tradeSettled({
            fillId: sold,
            side: 'sell',
            amount: 150_00n,
          })
        )
      })
      expect((await usdOf(customer.id)).available).toBe(150_00n)

      // Part of the gain goes out: more than the bank would hold if the
      // trades had not settled their cash
      const withdrawal = await withdraw(customer.id, 50_00n)
      await driveUntil(withdrawal.id, inState('settled'))
      expect((await usdOf(customer.id)).available).toBe(100_00n)

      // The bank sends the deposit back late, and only the deposit
      const bank = railsProvider.get()
      railsProvider.override({
        submitDeposit: () => Promise.reject(new Error('not called')),
        submitPayout: () => Promise.reject(new Error('not called')),
        getTransfer: async (reference, now) =>
          reference === settled.providerReference
            ? { reference, status: 'returned', reason: 'RETURNED_BY_BANK' }
            : bank.getTransfer(reference, now),
      })
      setClock(settled.completedAt!, WINDOW_SECONDS)
      await work()
      await work()

      expect(await rowOf(created.id)).toMatchObject({
        state: 'returned',
        failureReason: TRANSFER_REASONS.returned_by_bank,
      })
      expect((await rowOf(withdrawal.id)).state).toBe('settled')
      expect(await usdOf(customer.id)).toEqual({
        available: 0n,
        pending: 0n,
        locked: 0n,
      })
    })
  })

  it('ends the watch in the sweeper when the window closed while no check ran', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 46_00n)
    const settled = await driveUntil(created.id, inState('settled'))
    const before = await checksOf(created.id)

    // Nothing ran for two days
    setClock(settled.completedAt!, 2 * 86_400)
    await work()
    // One last check is queued, and the watch ends with it
    expect(await rowOf(created.id)).toMatchObject({
      state: 'settled',
      nextAttemptAt: null,
    })
    expect(await checksOf(created.id)).toBe(before + 1)
    await work()
    advance(86_400)
    await work()
    expect(await checksOf(created.id)).toBe(before + 1)
  })

  it('asks again later when the bank cannot answer the last check of the window', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 47_00n)
    const settled = await driveUntil(created.id, inState('settled'))
    // A registry of its own, whose transfer handlers give up after one try
    const handlers = registerTransferHandlers(createHandlerRegistry(), {
      maxAttempts: 1,
    })
    const workWith = () =>
      runBackgroundWork(t.db, {
        budgetMs: 20_000,
        workerId: `test:${crypto.randomUUID()}`,
        handlers,
      })

    railsProvider.override({
      submitDeposit: () => Promise.reject(new Error('not called')),
      submitPayout: () => Promise.reject(new Error('not called')),
      getTransfer: () =>
        Promise.reject(
          new ProviderError({
            code: 'PROVIDER_UNAVAILABLE',
            retryable: true,
            provider: 'rails',
          })
        ),
    })
    setClock(settled.completedAt!, WINDOW_SECONDS)
    await workWith() // the last check of the window is queued
    await workWith() // and the bank is down for it
    const waiting = await rowOf(created.id)
    expect(waiting.state).toBe('settled')
    // Not the end of the watch: the bank is asked again
    expect(waiting.nextAttemptAt).not.toBeNull()
    // and the check ended without dying, so nothing is held back
    expect(
      (await eventsOf(created.id)).map((event) => event.status)
    ).not.toContain('dead')

    railsProvider.override(undefined)
    clock = waiting.nextAttemptAt!
    await workWith()
    await workWith()
    expect(await rowOf(created.id)).toMatchObject({
      state: 'settled',
      nextAttemptAt: null,
    })
  })

  /** A bank whose answer to a check about a settled transfer cannot be read. */
  const bankCannotBeRead = () =>
    railsProvider.override({
      submitDeposit: () => Promise.reject(new Error('not called')),
      submitPayout: () => Promise.reject(new Error('not called')),
      getTransfer: () =>
        Promise.reject(
          new ProviderError({
            code: 'PROVIDER_INVALID_REQUEST',
            retryable: false,
            provider: 'rails',
          })
        ),
    })

  const unreadableAudit = (transferId: string) =>
    t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'transfers.transfer.status_unreadable'),
          eq(auditLog.entityId, transferId)
        )
      )

  it('keeps asking, and counts it as stuck, while the bank answers a settled deposit with something unreadable, and books the return that follows', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 250_00n)
    const settled = await driveUntil(created.id, inState('settled'))
    const stuckBefore = await stuckTransfers(t.db)

    bankCannotBeRead()
    setClock(settled.completedAt!, 60)
    await makeDue(created.id)
    await work()
    await work()

    // Still settled and still watched, with one high severity audit row
    const unreadable = await rowOf(created.id)
    expect(unreadable.state).toBe('settled')
    expect(unreadable.nextAttemptAt).not.toBeNull()
    expect(await unreadableAudit(created.id)).toEqual([
      expect.objectContaining({ severity: 'high' }),
    ])
    expect(await stuckTransfers(t.db)).toBe(stuckBefore + 1)

    // A second unreadable answer is not a second audit row
    setClock(settled.completedAt!, 120)
    await makeDue(created.id)
    await work()
    await work()
    expect(await unreadableAudit(created.id)).toHaveLength(1)
    expect((await rowOf(created.id)).nextAttemptAt).not.toBeNull()

    // The bank is readable again and says it took the money back
    bankSays({ status: 'returned', reason: 'RETURNED_BY_BANK' })
    setClock(settled.completedAt!, 180)
    await makeDue(created.id)
    await work()
    await work()
    expect((await rowOf(created.id)).state).toBe('returned')
    expect(await usdOf(customer.id)).toEqual({
      available: 0n,
      pending: 0n,
      locked: 0n,
    })
    expect(await stuckTransfers(t.db)).toBe(stuckBefore)
  })

  it('keeps asking after the window when the last answer is unreadable, until one can be read', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 251_00n)
    const settled = await driveUntil(created.id, inState('settled'))

    bankCannotBeRead()
    setClock(settled.completedAt!, WINDOW_SECONDS)
    await work() // the last check of the window is queued
    await work() // and the bank gives an answer no one can read
    const waiting = await rowOf(created.id)
    expect(waiting.state).toBe('settled')
    expect(waiting.nextAttemptAt).not.toBeNull()
    expect(await unreadableAudit(created.id)).toHaveLength(1)

    railsProvider.override(undefined)
    clock = waiting.nextAttemptAt!
    await work()
    await work()
    // Read after the window: the watch ends, and nothing is flagged
    expect(await rowOf(created.id)).toMatchObject({
      state: 'settled',
      nextAttemptAt: null,
      failureReason: null,
    })
  })

  it('keeps asking when the bank calls a settled deposit failed', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 252_00n)
    const settled = await driveUntil(created.id, inState('settled'))

    bankSays({ status: 'failed', reason: 'PROVIDER_FAILED' })
    setClock(settled.completedAt!, 60)
    await makeDue(created.id)
    await work()
    await work()
    const row = await rowOf(created.id)
    expect(row.state).toBe('settled')
    expect(row.nextAttemptAt).not.toBeNull()
    expect(await unreadableAudit(created.id)).toHaveLength(1)
  })

  it('counts a settled deposit as stuck when its last check died, with no next check queued', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 253_00n)
    const settled = await driveUntil(created.id, inState('settled'))
    const stuckBefore = await stuckTransfers(t.db)

    setClock(settled.completedAt!, WINDOW_SECONDS)
    await work() // queues the last check, and the sweeper clears the next one
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: DEFAULT_MAX_ATTEMPTS })
      .where(
        and(
          eq(outboxEvents.aggregateId, created.id),
          eq(outboxEvents.type, 'transfer.status_due'),
          eq(outboxEvents.status, 'pending')
        )
      )
    expect((await rowOf(created.id)).nextAttemptAt).toBeNull()
    expect(await stuckTransfers(t.db)).toBe(stuckBefore + 1)
  })

  it('is undone when the bank sends it back before it settles', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 120_13n)

    const returned = await driveUntil(created.id, inState('returned'))
    expect(returned).toMatchObject({
      failureReason: TRANSFER_REASONS.returned_by_bank,
      nextAttemptAt: null,
    })
    expect(returned.completedAt).not.toBeNull()
    expect(await usdOf(customer.id)).toEqual({
      available: 0n,
      pending: 0n,
      locked: 0n,
    })
    expect(await journalsOf(created.id)).toEqual(
      expect.arrayContaining([
        'deposit.initiated',
        'deposit.initiated.reverted',
      ])
    )
    expect(transferView(returned)).toMatchObject({
      state: 'returned',
      final: true,
      failureCode: 'RETURNED',
    })
    expect(returned.settledAt).toBeNull()
    expect(await withTx(t.db, (tx) => isTransferClosed(tx, created.id))).toBe(
      true
    )
  })

  it('is undone when the bank sends it back after it settled', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 60_14n)

    await driveUntil(created.id, inState('settled'))
    expect((await usdOf(customer.id)).available).toBe(60_14n)

    const returned = await driveUntil(created.id, inState('returned'))
    expect(returned.failureReason).toBe(TRANSFER_REASONS.returned_by_bank)
    expect(await usdOf(customer.id)).toEqual({
      available: 0n,
      pending: 0n,
      locked: 0n,
    })
    expect(await journalsOf(created.id)).toEqual(
      expect.arrayContaining([
        'deposit.settled.reverted',
        'deposit.initiated.reverted',
      ])
    )
    // The customer saw the money arrive: they are told it was taken back
    expect(returned.settledAt).not.toBeNull()
    expect(transferView(returned)).toMatchObject({
      state: 'returned',
      failureCode: 'RETURNED_LATE',
    })
  })

  it('books a late return the bank explains in its own words, and keeps them for staff', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 60_00n)
    await driveUntil(created.id, inState('settled'))

    // Not a reason code of ours: it must not stop the return
    bankSays({ status: 'returned', reason: 'R01-NSF' })
    const returned = await driveUntil(created.id, inState('returned'))

    expect(returned.failureReason).toBe(TRANSFER_REASONS.returned_by_bank)
    expect(await usdOf(customer.id)).toEqual({
      available: 0n,
      pending: 0n,
      locked: 0n,
    })
    expect(await lastMoveOf(created.id)).toMatchObject({
      fromState: 'settled',
      toState: 'returned',
      reason: TRANSFER_REASONS.returned_by_bank,
      detail: { providerReason: 'R01-NSF' },
    })
    expect(transferView(returned).state).toBe('returned')
  })

  it('fails a deposit the bank reports failed in its own words, and undoes it', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 35_00n)
    await work()
    expect((await rowOf(created.id)).state).toBe('submitted')

    bankSays({ status: 'failed', reason: 'Account closed (7)' })
    const failed = await driveUntil(created.id, inState('failed'))

    expect(failed.failureReason).toBe(TRANSFER_REASONS.provider_failed)
    expect(await usdOf(customer.id)).toEqual({
      available: 0n,
      pending: 0n,
      locked: 0n,
    })
    expect(await lastMoveOf(created.id)).toMatchObject({
      toState: 'failed',
      reason: TRANSFER_REASONS.provider_failed,
      detail: { providerReason: 'Account closed (7)' },
    })
  })

  it('queues nothing more for a settled deposit whose check for a return died, and counts it as stuck', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 40_00n)
    await driveUntil(created.id, inState('settled'))
    const stuckBefore = await stuckTransfers(t.db)

    // The next check for a return is queued, and its event dies
    await makeDue(created.id)
    await work()
    const [check] = await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: DEFAULT_MAX_ATTEMPTS })
      .where(
        and(
          eq(outboxEvents.aggregateId, created.id),
          eq(outboxEvents.status, 'pending')
        )
      )
      .returning()
    expect(check.type).toBe('transfer.status_due')
    const queued = (await eventsOf(created.id)).length

    for (let sweep = 0; sweep < 12; sweep += 1) {
      advance(30)
      await makeDue(created.id)
      const run = await work()
      expect(
        run.sweepers.find(
          (sweeper) => sweeper.name === 'transfers.status_checks'
        )
      ).toMatchObject({ status: 'done', stuck: stuckBefore + 1 })
    }
    expect(await eventsOf(created.id)).toHaveLength(queued)
    expect((await rowOf(created.id)).state).toBe('settled')

    // A person requeues the check, and the watch goes on
    await requeueDead(t.db, {
      eventId: check.eventId,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    await work()
    expect(
      (await eventsOf(created.id)).find(
        (event) => event.eventId === check.eventId
      )
    ).toMatchObject({ status: 'done' })
    expect(await stuckTransfers(t.db)).toBe(stuckBefore)
  })

  it('is parked when it comes back after the customer spent the money, and the ledger stays as it was', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 60_14n)
    await driveUntil(created.id, inState('settled'))

    // Most of it goes into shares before the bank takes it back. It cannot
    // leave yet
    await expect(withdraw(customer.id, 50_00n)).rejects.toMatchObject({
      code: 'DEPOSIT_NOT_CLEARED',
    })
    await buyTestShares(t, customer.id, { cents: 50_00n })
    const before = await usdOf(customer.id)
    expect(before.available).toBe(10_14n)

    const parked = await driveUntil(created.id, inState('parked'))
    expect(parked).toMatchObject({
      failureReason: TRANSFER_REASONS.late_return_uncovered,
      nextAttemptAt: null,
    })
    expect(await usdOf(customer.id)).toEqual(before)
    expect(await journalsOf(created.id)).toEqual([
      'deposit.initiated',
      'deposit.settled',
    ])
    // The customer saw it complete. Now a person looks, and it says so
    expect(transferView(parked)).toMatchObject({
      state: 'in_review',
      final: false,
      failureCode: null,
    })
    expect((await transferTimeline(t.db, parked)).slice(-2)).toMatchObject([
      {
        title: 'Money arrived',
        description: 'It was added to your available balance.',
      },
      {
        title: 'In review',
        description: 'Your bank took the deposit back.',
        tone: 'attention',
      },
    ])
    const [audit] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'transfers.transfer.parked'),
          eq(auditLog.entityId, created.id)
        )
      )
    expect(audit).toMatchObject({
      severity: 'high',
      before: { state: 'settled' },
      after: { state: 'parked', reason: 'LATE_RETURN_UNCOVERED' },
    })
  })

  it('fails for good when the provider refuses it, with nothing posted', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 80_15n)

    await work()
    const failed = await rowOf(created.id)
    expect(failed).toMatchObject({
      state: 'failed',
      failureReason: 'PROVIDER_REJECTED',
    })
    expect(await journalsOf(created.id)).toEqual([])
    expect(failureCodeOf(failed)).toBe('DECLINED')
  })

  it('waits out a provider that is down twice, and goes on at the third try', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 30_16n)

    await work()
    expect((await rowOf(created.id)).state).toBe('created')
    const settled = await driveUntil(created.id, inState('settled'))
    expect(settled.state).toBe('settled')

    const [first] = await eventsOf(created.id)
    expect(first).toMatchObject({
      type: 'transfer.created',
      status: 'done',
      attempts: 3,
    })
    expect((await usdOf(customer.id)).available).toBe(30_16n)
  })

  it('is parked after the status checks run out, and nothing is undone', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 45_00n)
    await work()
    expect((await rowOf(created.id)).state).toBe('submitted')

    // A bank that never gives an answer
    railsProvider.override({
      submitDeposit: () => Promise.reject(new Error('not called')),
      submitPayout: () => Promise.reject(new Error('not called')),
      getTransfer: async (reference) => ({ reference, status: 'pending' }),
    })
    await t.db
      .update(transfers)
      .set({ attempt: MAX_STATUS_CHECKS - 1 })
      .where(eq(transfers.id, created.id))

    const parked = await driveUntil(created.id, inState('parked'))
    expect(parked.failureReason).toBe(TRANSFER_REASONS.status_checks_exhausted)
    expect(await usdOf(customer.id)).toEqual({
      available: 0n,
      pending: 45_00n,
      locked: 0n,
    })
    expect(transferView(parked).state).toBe('processing')
  })

  it('is left as it is and counted as stuck while an event of it is dead, and moves on once it is requeued', async () => {
    const customer = await createTestCustomer(t)
    // Parked transfers of other tests are counted too
    const stuckBefore = await stuckTransfers(t.db)
    const created = await deposit(customer.id, 20_00n)
    const [event] = await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: DEFAULT_MAX_ATTEMPTS })
      .where(eq(outboxEvents.aggregateId, created.id))
      .returning()

    const run = await work()
    expect(
      run.sweepers.find((sweeper) => sweeper.name === 'transfers.status_checks')
    ).toMatchObject({ status: 'done', stuck: stuckBefore + 1 })
    expect(run.stuck).toBe(stuckBefore + 1)
    const waiting = await rowOf(created.id)
    expect(waiting).toMatchObject({ state: 'created', failureReason: null })
    expect(transferView(waiting).state).toBe('processing')
    // Nothing was queued behind the dead event
    expect(await eventsOf(created.id)).toHaveLength(1)

    // A person requeues the event, and the deposit goes on
    expect(
      await requeueDead(t.db, {
        eventId: event.eventId,
        actor: { type: 'operator', id: 'op_morgan' },
      })
    ).toBe(true)
    const settled = await driveUntil(created.id, inState('settled'))
    expect(settled.failureReason).toBeNull()
    expect((await work()).stuck).toBe(stuckBefore)
  })

  it('is parked on the last attempt its handler was registered with', async () => {
    const customer = await createTestCustomer(t)
    // The mock bank stays down for an amount ending in 17
    const created = await deposit(customer.id, 20_17n)
    // A registry of its own, whose transfer handlers give up after three
    const handlers = registerTransferHandlers(createHandlerRegistry(), {
      maxAttempts: 3,
    })

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await runBackgroundWork(t.db, {
        budgetMs: 20_000,
        workerId: `test:${crypto.randomUUID()}`,
        handlers,
      })
      await makeDue(created.id)
    }

    const parked = await rowOf(created.id)
    expect(parked).toMatchObject({
      state: 'parked',
      failureReason: TRANSFER_REASONS.provider_retries_exhausted,
    })
    const [event] = await eventsOf(created.id)
    expect(event).toMatchObject({ status: 'done', attempts: 3 })
  })
})

describe('a withdrawal to a bank account', () => {
  it('is screened with the account number, not the id of the funding source', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 12_00n)

    const provider = await providerOf(t.db, created)
    // The savings account of the demo, ending 9073
    expect(provider.counterparty).toEqual({
      kind: 'bank_account',
      reference: '4400009073',
    })
    // Let it finish, so the next test's background work finds nothing of it
    await driveUntil(created.id, inState('settled'))
  })
})

describe('a withdrawal', () => {
  it('locks the amount at once, is screened, sent and settled', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 500_00n)
    const bankBefore = await balanceOf(t.db, 'plat:bank', 'USD', 'available')

    const created = await withdraw(customer.id, 120_50n)
    expect(created.state).toBe('created')
    expect(await usdOf(customer.id)).toEqual({
      available: 379_50n,
      pending: 0n,
      locked: 120_50n,
    })
    expect(transferView(created).state).toBe('processing')

    await work()
    expect((await rowOf(created.id)).state).toBe('submitted')

    const settled = await driveUntil(created.id, inState('settled'))
    expect(settled.completedAt).not.toBeNull()
    expect(await usdOf(customer.id)).toEqual({
      available: 379_50n,
      pending: 0n,
      locked: 0n,
    })
    expect(await balanceOf(t.db, 'plat:bank', 'USD', 'available')).toBe(
      bankBefore - 120_50n
    )
    expect(await journalsOf(created.id)).toEqual([
      'withdrawal.locked',
      'withdrawal.settled',
    ])

    const timeline = await transferTimeline(t.db, settled)
    expect(timeline.map((entry) => entry.title)).toEqual([
      'Withdrawal requested',
      'Sent to the bank',
      'Money sent',
    ])
  })

  it('is refused with nothing written when the money is not there', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 20_00n)

    await expect(withdraw(customer.id, 20_01n)).rejects.toMatchObject({
      status: 409,
      code: 'INSUFFICIENT_FUNDS',
    })
    expect(
      await t.db
        .select()
        .from(transfers)
        .where(eq(transfers.customerId, customer.id))
    ).toEqual([])
    expect(await usdOf(customer.id)).toEqual({
      available: 20_00n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('refuses an amount outside the limits and an account that is not linked', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 20_000_00n)

    await expect(withdraw(customer.id, 10_000_01n)).rejects.toMatchObject({
      status: 422,
      errors: [
        { path: 'amount', message: 'The largest withdrawal is $10,000.00.' },
      ],
    })
    await expect(
      withTx(t.db, (tx) =>
        createDeposit(tx, {
          customerId: customer.id,
          amount: 10_00n,
          fundingSourceId: 'fs_typed_by_hand',
          actor: jordan,
          now: clock,
        })
      )
    ).rejects.toMatchObject({
      status: 422,
      errors: [{ path: 'fundingSourceId' }],
    })
  })

  it('makes one transfer and one lock of two calls under one key', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const key = crypto.randomUUID()
    const once = (amount = 30_00n): Promise<CreateTransferResult> =>
      withTx(t.db, (tx) =>
        createWithdrawal(tx, {
          customerId: customer.id,
          amount,
          fundingSourceId: 'fs_demo_savings',
          actor: jordan,
          now: clock,
          idempotencyKey: key,
        })
      )

    // Both rows have the id the key gives. The second waits on it, then
    // fails: a route answers that 409 IDEMPOTENCY_CONFLICT (ADR 0005,
    // layer 3)
    const results = await Promise.allSettled([once(), once()])
    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ])
    const failed = results.find((result) => result.status === 'rejected')
    expect(isIdempotencyKeyViolation(failed?.reason)).toBe(true)
    expect(await transfersOf(customer.id)).toHaveLength(1)
    expect((await usdOf(customer.id)).locked).toBe(30_00n)

    // Another request under the same key fails the same way
    const other = await once(31_00n).catch((error: unknown) => error)
    expect(isIdempotencyKeyViolation(other)).toBe(true)
    expect(await transfersOf(customer.id)).toHaveLength(1)
  })

  it('gives the money back when the provider refuses the payout', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 25_15n)

    await work()
    const failed = await rowOf(created.id)
    expect(failed).toMatchObject({
      state: 'failed',
      failureReason: 'PROVIDER_REJECTED',
    })
    expect(await usdOf(customer.id)).toEqual({
      available: 100_00n,
      pending: 0n,
      locked: 0n,
    })
    expect(transferView(failed)).toMatchObject({
      state: 'failed',
      failureCode: 'DECLINED',
    })
  })

  it('gives the money back when the receiving bank sends it back after it settled', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 25_14n)

    await driveUntil(created.id, inState('settled'))
    expect((await usdOf(customer.id)).available).toBe(74_86n)
    await driveUntil(created.id, inState('returned'))
    expect(await usdOf(customer.id)).toEqual({
      available: 100_00n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('is parked with the money still locked when the provider stays down', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 40_17n)

    const parked = await driveUntil(created.id, inState('parked'))
    expect(parked.failureReason).toBe(
      TRANSFER_REASONS.provider_retries_exhausted
    )
    // Any try may have reached the provider: the park says so, and a
    // person asks the provider before failing it
    expect(parked.parkedFrom).toBe('submitting')
    expect(
      (await timelineOf(t.db, 'transfer', created.id)).at(-1)
    ).toMatchObject({
      toState: 'parked',
      detail: expect.objectContaining({ providerMayHave: true }),
    })
    expect(await usdOf(customer.id)).toEqual({
      available: 59_83n,
      pending: 0n,
      locked: 40_17n,
    })
    // The customer still sees it as under way
    expect(transferView(parked)).toMatchObject({
      state: 'processing',
      final: false,
    })
    expect(await withTx(t.db, (tx) => isTransferClosed(tx, created.id))).toBe(
      false
    )
    // Parked before the outbox gave up: no event of it died
    const events = await eventsOf(created.id)
    expect(events.map((event) => event.status)).not.toContain('dead')
    expect(
      events.find((event) => event.type === 'transfer.cleared')
    ).toMatchObject({ status: 'done', attempts: DEFAULT_MAX_ATTEMPTS })
  })

  it('waits in review while held, then goes out once a person releases it', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const holdId = `hold_${crypto.randomUUID()}`
    holdEverything(holdId)

    const created = await withdraw(customer.id, 70_00n)
    await work()
    const held = await rowOf(created.id)
    expect(held).toMatchObject({ state: 'held', holdId })
    expect((await usdOf(customer.id)).locked).toBe(70_00n)

    // The customer is told it is in review, and nothing about why
    const view = transferView(held)
    expect(view).toMatchObject({ state: 'in_review', final: false })
    const timeline = await transferTimeline(t.db, held)
    expect(timeline.at(-1)).toMatchObject({
      title: 'In review',
      tone: 'attention',
    })
    const shown = JSON.stringify({ view, timeline })
    expect(shown).not.toContain('SCREENING')
    expect(shown).not.toContain(holdId)

    // Held means held: more work moves nothing
    advance(60)
    await makeDue(created.id)
    await work()
    expect((await rowOf(created.id)).state).toBe('held')

    await decide(created.id, holdId, 'released')
    const settled = await driveUntil(created.id, inState('settled'))
    expect(settled.failureReason).toBeNull()
    expect(await usdOf(customer.id)).toEqual({
      available: 30_00n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('ends with the money back when a person rejects it after a hold', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const holdId = `hold_${crypto.randomUUID()}`
    holdEverything(holdId)

    const created = await withdraw(customer.id, 70_00n)
    await work()
    expect((await rowOf(created.id)).state).toBe('held')

    await decide(created.id, holdId, 'rejected')
    await work()
    const rejected = await rowOf(created.id)
    expect(rejected).toMatchObject({
      state: 'rejected',
      failureReason: TRANSFER_REASONS.screening_rejected,
    })
    expect(await usdOf(customer.id)).toEqual({
      available: 100_00n,
      pending: 0n,
      locked: 0n,
    })
    // Told as a plain failure, the same as one nobody can explain
    expect(transferView(rejected)).toMatchObject({
      state: 'failed',
      failureCode: 'NOT_COMPLETED',
    })

    // The other decision arriving later changes nothing
    await decide(created.id, holdId, 'released')
    await work()
    expect((await rowOf(created.id)).state).toBe('rejected')
    expect(await journalsOf(created.id)).toEqual([
      'withdrawal.locked',
      'withdrawal.locked.reverted',
    ])
  })

  it('does not act on a decision for another hold', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    holdEverything('hold_the_real_one')
    const created = await withdraw(customer.id, 10_00n)
    await work()

    const stray = screeningEvent({
      subject: { type: 'transfer', id: created.id },
      holdId: 'hold_some_other',
      resolution: 'released',
    })
    await expect(
      withTx(t.db, (tx) =>
        onScreeningReleased(tx, {
          id: 0n,
          eventId: crypto.randomUUID(),
          aggregateType: stray.aggregateType,
          aggregateId: stray.aggregateId,
          type: stray.type,
          payload: stray.payload ?? {},
          attempt: 1,
          requeues: 0,
          createdAt: clock,
        })
      )
    ).rejects.toThrow(/another hold/)
    expect((await rowOf(created.id)).state).toBe('held')
  })
})

describe('a decision on a hold', () => {
  /** A decision whose payload is not one, for the transfer given. */
  const malformed = (transferId: string, payload: Record<string, unknown>) => {
    const event = screeningEvent({
      subject: { type: 'transfer', id: transferId },
      holdId: 'hold_whatever',
      resolution: 'released',
    })
    return { ...event, key: `bad:${crypto.randomUUID()}`, payload }
  }

  it('that died leaves the transfer in review and counts it as stuck, until it is requeued', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const holdId = `hold_${crypto.randomUUID()}`
    holdEverything(holdId)
    const created = await withdraw(customer.id, 20_00n)
    await work()
    expect((await rowOf(created.id)).state).toBe('held')
    const stuckBefore = await stuckTransfers(t.db)

    await decide(created.id, holdId, 'released')
    const [decision] = await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: DEFAULT_MAX_ATTEMPTS })
      .where(
        and(
          eq(outboxEvents.aggregateId, created.id),
          eq(outboxEvents.type, 'transfer.screening.decided')
        )
      )
      .returning()

    const run = await work()
    expect(
      run.sweepers.find((sweeper) => sweeper.name === 'transfers.status_checks')
    ).toMatchObject({ stuck: stuckBefore + 1 })
    expect(transferView(await rowOf(created.id))).toMatchObject({
      state: 'in_review',
    })
    expect((await usdOf(customer.id)).locked).toBe(20_00n)

    await requeueDead(t.db, {
      eventId: decision.eventId,
      actor: { type: 'operator', id: 'op_morgan' },
    })
    await driveUntil(created.id, inState('settled'))
    expect(await stuckTransfers(t.db)).toBe(stuckBefore)
  })

  describe('released for a customer who can no longer be paid', () => {
    const releaseFor = async (
      change: (customerId: string, userId: string) => Promise<void>
    ) => {
      const customer = await createTestCustomer(t)
      await fundTestCustomer(t, customer.id, 100_00n)
      const holdId = `hold_${crypto.randomUUID()}`
      holdEverything(holdId)
      const created = await withdraw(customer.id, 20_00n)
      await work()
      expect((await rowOf(created.id)).state).toBe('held')

      await change(customer.id, customer.userId)
      await decide(created.id, holdId, 'released')
      await work()
      await work()
      return { customer, created }
    }

    it('parks the payout when the customer is no longer active, and sends nothing', async () => {
      const { customer, created } = await releaseFor(async (customerId) => {
        await t.db
          .update(customers)
          .set({ status: 'restricted' })
          .where(eq(customers.id, customerId))
      })

      const parked = await rowOf(created.id)
      expect(parked).toMatchObject({
        state: 'parked',
        failureReason: TRANSFER_REASONS.customer_not_payable,
        providerReference: null,
      })
      // Locked still, and no payout event was queued
      expect((await usdOf(customer.id)).locked).toBe(20_00n)
      expect(
        (await eventsOf(created.id)).filter(
          (event) => event.type === 'transfer.cleared'
        )
      ).toEqual([])
      expect(await journalsOf(created.id)).toEqual(['withdrawal.locked'])
      expect(await stuckTransfers(t.db)).toBeGreaterThan(0)
    })

    it('parks the payout when the customer role was taken away', async () => {
      const { created } = await releaseFor(async (_customerId, userId) => {
        await withTx(t.db, (tx) =>
          setRoles(tx, { userId, roles: [], grantedBy: 'test' })
        )
      })
      expect(await rowOf(created.id)).toMatchObject({
        state: 'parked',
        failureReason: TRANSFER_REASONS.customer_not_payable,
      })
    })

    it('parks it again, and pays nothing, when a person resumes it while the customer is still not payable', async () => {
      const { customer, created } = await releaseFor(async (customerId) => {
        await t.db
          .update(customers)
          .set({ status: 'restricted' })
          .where(eq(customers.id, customerId))
      })
      expect((await rowOf(created.id)).parkedFrom).toBe('submitting')

      // A person resumes it before looking at the customer
      await withTx(t.db, async (tx) => {
        const transfer = await lockTransfer(tx, created.id)
        await unparkTransfer(tx, transfer!, {
          to: 'submitting',
          actor: { type: 'operator', id: 'op_morgan' },
          now: clock,
        })
      })
      await work()

      expect(await rowOf(created.id)).toMatchObject({
        state: 'parked',
        parkedFrom: 'submitting',
        failureReason: TRANSFER_REASONS.customer_not_payable,
        providerReference: null,
        resumes: 1,
      })
      const bankRecords = await t.db
        .select()
        .from(mockProviderRecords)
        .where(
          and(
            eq(mockProviderRecords.kind, 'rails'),
            sql`${mockProviderRecords.data}->>'transferId' = ${created.id}`
          )
        )
      expect(bankRecords).toEqual([])
      expect((await usdOf(customer.id)).locked).toBe(20_00n)
      expect(await journalsOf(created.id)).toEqual(['withdrawal.locked'])

      // No try reached the provider, before or since: the earlier park
      // was before the payout, so the new one says the provider cannot
      // have it, and the payout cannot be marked settled
      const moves = await timelineOf(t.db, 'transfer', created.id)
      expect(moves.at(-1)).toMatchObject({
        toState: 'parked',
        reason: TRANSFER_REASONS.customer_not_payable,
        detail: { providerMayHave: false },
      })
    })
  })

  it('that is malformed changes nothing for a transfer no longer held, and holds nothing back', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 30_00n)
    await work()
    expect((await rowOf(created.id)).state).toBe('submitted')

    await append(t.db, malformed(created.id, { resolution: 'released' }))
    await append(t.db, malformed(created.id, { holdId: 7 }))
    await work()

    const events = await eventsOf(created.id)
    expect(events.map((event) => event.status)).not.toContain('dead')
    expect(
      events.filter((event) => event.type === 'transfer.screening.decided')
    ).toEqual([
      expect.objectContaining({ status: 'done', attempts: 1 }),
      expect.objectContaining({ status: 'done', attempts: 1 }),
    ])
    // The status checks go on, and the payout settles
    const settled = await driveUntil(created.id, inState('settled'))
    expect(settled.failureReason).toBeNull()
  })

  it('that is malformed still fails for a transfer that is held', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    holdEverything('hold_the_real_one')
    const created = await withdraw(customer.id, 10_00n)
    await work()
    expect((await rowOf(created.id)).state).toBe('held')

    const bad = malformed(created.id, { resolution: 'released' })
    await expect(
      withTx(t.db, (tx) =>
        onScreeningDecided(tx, {
          id: 0n,
          eventId: crypto.randomUUID(),
          aggregateType: bad.aggregateType,
          aggregateId: bad.aggregateId,
          type: bad.type,
          payload: bad.payload,
          attempt: 1,
          requeues: 0,
          createdAt: clock,
        })
      )
    ).rejects.toThrow(/id of its hold/)
    expect((await rowOf(created.id)).state).toBe('held')
  })
})

describe('the detail of a transfer', () => {
  it('reads the row, its address and its timeline in one snapshot', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 21_00n)
    await driveUntil(created.id, inState('settled'))

    // The pool, as a read route gets it, with every transaction noted
    const opened: unknown[] = []
    const db = new Proxy(t.db, {
      get(target, property, receiver) {
        if (property !== 'transaction') {
          return Reflect.get(target, property, receiver) as unknown
        }
        return (...args: Parameters<typeof target.transaction>) => {
          opened.push(args[1])
          return target.transaction(...args)
        }
      },
    })

    const detail = await transferDetail(db, customer.id, created.id)

    expect(opened).toEqual([
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    ])
    expect(detail?.view).toMatchObject({ id: created.id, state: 'completed' })
    expect(detail?.timeline.map((entry) => entry.title)).toEqual([
      'Deposit requested',
      'Requested from your bank',
      'Money arrived',
    ])
    // Another customer's transfer is not there for them
    const other = await createTestCustomer(t)
    expect(await transferDetail(db, other.id, created.id)).toBeNull()
  })
})

describe('the ledger behind a customer', () => {
  it('sees nothing of a transfer of someone else', async () => {
    const one = await createTestCustomer(t)
    const other = await createTestCustomer(t)
    const created = await deposit(one.id, 15_00n)
    await driveUntil(created.id, inState('settled'))

    expect(await usdOf(other.id)).toEqual({
      available: 0n,
      pending: 0n,
      locked: 0n,
    })
    expect(
      await balanceOf(t.db, customerAccountCode(one.id), 'USD', 'available')
    ).toBe(15_00n)
  })
})

/** Gives a customer ACUSD the way the product does: dollars in, then a mint. */
async function fundAcusd(customerId: string, cents: bigint) {
  const reference = crypto.randomUUID()
  const deposit = { transferId: reference, customerId, amount: cents }
  const mint = { conversionId: reference, customerId, usdAmount: cents }
  await withTx(t.db, async (tx) => {
    for (const journal of [
      depositInitiated(deposit),
      depositSettled(deposit),
      mintLocked(mint),
      ...mintAccepted(mint),
      mintConfirmed(mint),
    ]) {
      await post(tx, journal)
    }
  })
}

async function acusdOf(customerId: string) {
  const acusd = (await customerBalances(t.db, customerId)).find(
    (balance) => balance.asset.code === 'ACUSD'
  )
  return { available: acusd?.available ?? 0n, locked: acusd?.locked ?? 0n }
}

let addressCount = 0
/** An address on the customer's list, usable at once unless told otherwise. */
async function anAddress(customerId: string, coolOffHours = 0) {
  addressCount += 1
  const address = `0x${addressCount.toString(16).padStart(40, '7e')}`
  return withTx(t.db, (tx) =>
    addDestination(tx, {
      customerId,
      label: `Wallet ${addressCount}`,
      address,
      details: OWN_WALLET,
      actor: jordan,
      now: clock,
      coolOffHours,
    })
  )
}

function sendTo(customerId: string, destinationId: string, units: bigint) {
  return withTx(t.db, (tx) =>
    createWithdrawal(tx, {
      customerId,
      amount: units,
      destinationId,
      actor: jordan,
      now: clock,
    })
  )
}

describe('a withdrawal to an address', () => {
  it('locks ACUSD, is screened, sent to the network and confirmed', async () => {
    const customer = await createTestCustomer(t)
    await fundAcusd(customer.id, 100_00n)
    const destination = await anAddress(customer.id)
    const supplyBefore = await balanceOf(
      t.db,
      'plat:external',
      'ACUSD',
      'circulation'
    )

    const { transfer: created } = await sendTo(
      customer.id,
      destination.id,
      25_500000n
    )
    expect(created).toMatchObject({
      rail: 'chain',
      asset: 'ACUSD',
      destinationId: destination.id,
      fundingSourceId: null,
    })
    expect(await acusdOf(customer.id)).toEqual({
      available: 74_500000n,
      locked: 25_500000n,
    })

    await work()
    const submitted = await rowOf(created.id)
    expect(submitted.state).toBe('submitted')
    expect(submitted.providerReference).toMatch(/^0x[0-9a-f]{64}$/)

    const settled = await driveUntil(created.id, inState('settled'))
    // A send on the network is final: nothing is watched after it
    expect(settled.nextAttemptAt).toBeNull()
    expect(await acusdOf(customer.id)).toEqual({
      available: 74_500000n,
      locked: 0n,
    })
    expect(await balanceOf(t.db, 'plat:external', 'ACUSD', 'circulation')).toBe(
      supplyBefore + 25_500000n
    )

    const [view] = await transferViews(t.db, [settled])
    expect(view).toMatchObject({
      state: 'completed',
      amount: '25.500000',
      fundingSource: null,
      destination: {
        id: destination.id,
        label: destination.label,
        // Kept in lower case, and shown with the capitals of its checksum
        address: checksumAddress(destination.address),
      },
    })
    expect(view.destination?.address).not.toBe(destination.address)
    const timeline = await transferTimeline(t.db, settled)
    expect(timeline.map((entry) => entry.title)).toEqual([
      'Withdrawal requested',
      "Checking the recipient's details",
      'Sent to the network',
      'Confirmed',
    ])
  })

  it('gives the tokens back when the send fails on the network', async () => {
    const customer = await createTestCustomer(t)
    await fundAcusd(customer.id, 50_00n)
    const destination = await anAddress(customer.id)
    const { transfer } = await sendTo(customer.id, destination.id, 25_130000n)

    const failed = await driveUntil(transfer.id, inState('failed'))
    expect(failed.failureReason).toBe('SEND_FAILED_ON_NETWORK')
    expect(await acusdOf(customer.id)).toEqual({
      available: 50_000000n,
      locked: 0n,
    })
    expect(transferView(failed)).toMatchObject({
      state: 'failed',
      failureCode: 'NOT_COMPLETED',
    })
  })

  it('is refused with a code of its own while the address is in its cool-off', async () => {
    const customer = await createTestCustomer(t)
    await fundAcusd(customer.id, 50_00n)
    const destination = await anAddress(customer.id, 24)

    await expect(
      sendTo(customer.id, destination.id, 10_000000n)
    ).rejects.toMatchObject({
      status: 409,
      code: 'DESTINATION_COOLING_OFF',
    })
    expect(await acusdOf(customer.id)).toEqual({
      available: 50_000000n,
      locked: 0n,
    })

    // A day later it goes through
    advance(24 * 3600)
    const { transfer } = await sendTo(customer.id, destination.id, 10_000000n)
    expect(transfer.state).toBe('created')
  })

  it("refuses an address that was removed, or that is someone else's", async () => {
    const customer = await createTestCustomer(t)
    const other = await createTestCustomer(t)
    await fundAcusd(customer.id, 50_00n)
    const removed = await anAddress(customer.id)
    await withTx(t.db, (tx) =>
      removeDestination(tx, {
        customerId: customer.id,
        destinationId: removed.id,
        actor: jordan,
        now: clock,
      })
    )
    const theirs = await anAddress(other.id)

    for (const destinationId of [removed.id, theirs.id]) {
      await expect(
        sendTo(customer.id, destinationId, 10_000000n)
      ).rejects.toMatchObject({
        status: 422,
        errors: [{ path: 'destinationId' }],
      })
    }
  })

  it('keeps an address on the list once, and lets it be added again after it was removed', async () => {
    const customer = await createTestCustomer(t)
    const first = await anAddress(customer.id)
    const again = () =>
      withTx(t.db, (tx) =>
        addDestination(tx, {
          customerId: customer.id,
          label: 'The same one',
          address: first.address.toUpperCase().replace('0X', '0x'),
          details: OWN_WALLET,
          actor: jordan,
          now: clock,
        })
      )
    await expect(again()).rejects.toMatchObject({
      status: 409,
      code: 'DESTINATION_EXISTS',
    })

    await withTx(t.db, (tx) =>
      removeDestination(tx, {
        customerId: customer.id,
        destinationId: first.id,
        actor: jordan,
        now: clock,
      })
    )
    const back = await again()
    expect(back.id).not.toBe(first.id)
    expect(back.usableAfter.getTime()).toBeGreaterThan(clock.getTime())
  })

  it('is parked as one the provider has when its status checks find the bank down every time', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 30_00n)
    const submitted = await driveUntil(created.id, inState('submitted'))
    const bank = railsProvider.get()
    railsProvider.override({
      submitDeposit: (input) => bank.submitDeposit(input),
      submitPayout: (input) => bank.submitPayout(input),
      getTransfer: () =>
        Promise.reject(
          new ProviderError({
            code: 'PROVIDER_UNAVAILABLE',
            retryable: true,
            provider: 'rails',
          })
        ),
    })
    const handlers = registerTransferHandlers(createHandlerRegistry(), {
      maxAttempts: 1,
    })
    await makeDue(submitted.id)
    // The sweeper queues the check, and the next run finds the bank down
    for (let run = 0; run < 2; run += 1) {
      await runBackgroundWork(t.db, {
        budgetMs: 20_000,
        workerId: `test:${crypto.randomUUID()}`,
        handlers,
      })
    }

    expect(await rowOf(created.id)).toMatchObject({
      state: 'parked',
      parkedFrom: 'submitted',
      failureReason: TRANSFER_REASONS.provider_retries_exhausted,
    })
    expect(
      (await timelineOf(t.db, 'transfer', created.id)).at(-1)
    ).toMatchObject({
      toState: 'parked',
      detail: expect.objectContaining({ providerMayHave: true }),
    })
  })

  it('is parked with the tokens still locked when the custodian stays down', async () => {
    const customer = await createTestCustomer(t)
    await fundAcusd(customer.id, 50_00n)
    const destination = await anAddress(customer.id)
    const { transfer } = await sendTo(customer.id, destination.id, 25_170000n)

    const parked = await driveUntil(transfer.id, inState('parked'))
    expect(parked.failureReason).toBe(
      TRANSFER_REASONS.provider_retries_exhausted
    )
    expect(await acusdOf(customer.id)).toEqual({
      available: 24_830000n,
      locked: 25_170000n,
    })
  })

  const removeAddress = (customerId: string, destinationId: string) =>
    withTx(t.db, (tx) =>
      removeDestination(tx, {
        customerId,
        destinationId,
        actor: jordan,
        now: clock,
      })
    )

  it('stops a send whose address was removed before it went out, and gives the tokens back', async () => {
    const customer = await createTestCustomer(t)
    await fundAcusd(customer.id, 50_00n)
    const destination = await anAddress(customer.id)
    const { transfer } = await sendTo(customer.id, destination.id, 30_000000n)
    // The customer spots an address they did not add, and removes it
    await removeAddress(customer.id, destination.id)

    await work()
    const failed = await rowOf(transfer.id)
    expect(failed).toMatchObject({
      state: 'failed',
      failureReason: TRANSFER_REASONS.destination_removed,
      providerReference: null,
    })
    expect(await acusdOf(customer.id)).toEqual({
      available: 50_000000n,
      locked: 0n,
    })
    expect(await journalsOf(transfer.id)).toEqual([
      'withdrawal.locked',
      'withdrawal.locked.reverted',
    ])
    // Nothing was handed to the custodian
    expect((await eventsOf(transfer.id)).map((event) => event.type)).toEqual([
      'transfer.created',
    ])
    // The customer removed it, so they are told so
    expect(transferView(failed)).toMatchObject({
      state: 'failed',
      failureCode: 'ADDRESS_REMOVED',
    })
  })

  it('stops a held send whose address was removed during the review, when a person releases it', async () => {
    const customer = await createTestCustomer(t)
    await fundAcusd(customer.id, 50_00n)
    const destination = await anAddress(customer.id)
    const holdId = `hold_${crypto.randomUUID()}`
    holdEverything(holdId)
    const { transfer } = await sendTo(customer.id, destination.id, 30_000000n)
    await work()
    expect((await rowOf(transfer.id)).state).toBe('held')

    await removeAddress(customer.id, destination.id)
    await decide(transfer.id, holdId, 'released')
    await work()

    const failed = await rowOf(transfer.id)
    expect(failed).toMatchObject({
      state: 'failed',
      failureReason: TRANSFER_REASONS.destination_removed,
      providerReference: null,
    })
    expect(await acusdOf(customer.id)).toEqual({
      available: 50_000000n,
      locked: 0n,
    })
    expect(
      (await eventsOf(transfer.id)).map((event) => event.type)
    ).not.toContain('transfer.cleared')
  })

  it('still sends to an address removed after the send was handed over', async () => {
    const customer = await createTestCustomer(t)
    await fundAcusd(customer.id, 50_00n)
    const destination = await anAddress(customer.id)
    const { transfer } = await sendTo(customer.id, destination.id, 30_000000n)
    await work()
    expect((await rowOf(transfer.id)).state).toBe('submitted')

    await removeAddress(customer.id, destination.id)
    const settled = await driveUntil(transfer.id, inState('settled'))
    expect(settled.failureReason).toBeNull()
    expect(await acusdOf(customer.id)).toEqual({
      available: 20_000000n,
      locked: 0n,
    })
  })
})

describe('a parked transfer', () => {
  const morgan = { type: 'operator', id: 'op_morgan' } as const

  const unpark = (
    transferId: string,
    input: { to: Transfer['state']; reason?: string }
  ) =>
    withTx(t.db, async (tx) => {
      const transfer = await lockTransfer(tx, transferId)
      return unparkTransfer(tx, transfer!, {
        ...input,
        actor: morgan,
        now: clock,
      })
    })

  it('remembers where it was parked from, and a person settles a withdrawal the bank really paid', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    // The bank stays down for every try of the payout
    const created = await withdraw(customer.id, 40_17n)
    const parked = await driveUntil(created.id, inState('parked'))
    expect(parked.parkedFrom).toBe('submitting')

    // Staff learn from the bank that the payout went out after all
    const settled = await unpark(created.id, {
      to: 'settled',
      reason: 'PAYOUT_CONFIRMED',
    })
    expect(settled).toMatchObject({ state: 'settled', parkedFrom: null })
    expect(settled.completedAt).toEqual(clock)
    expect(await journalsOf(created.id)).toEqual([
      'withdrawal.locked',
      'withdrawal.settled',
    ])
    expect(await usdOf(customer.id)).toEqual({
      available: 59_83n,
      pending: 0n,
      locked: 0n,
    })
    expect(await lastMoveOf(created.id)).toMatchObject({
      fromState: 'parked',
      toState: 'settled',
      reason: 'PAYOUT_CONFIRMED',
      actorType: 'operator',
      actorId: 'op_morgan',
    })
    const [audit] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'transfers.transfer.unparked'),
          eq(auditLog.entityId, created.id)
        )
      )
    expect(audit).toMatchObject({
      actorType: 'operator',
      severity: 'high',
      before: { state: 'parked', parkedFrom: 'submitting' },
      after: { state: 'settled' },
    })
  })

  it('does not watch a settled withdrawal that never had a provider reference', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 41_17n)
    await driveUntil(created.id, inState('parked'))
    expect((await rowOf(created.id)).providerReference).toBeNull()

    const settled = await unpark(created.id, {
      to: 'settled',
      reason: 'PAYOUT_CONFIRMED',
    })
    // Nothing to ask the bank about: no return watch is started
    expect(settled.nextAttemptAt).toBeNull()

    // A check that was queued anyway ends quietly, and does not die
    await append(t.db, statusDueEvent(created.id, 1, 5))
    await work()
    const events = await eventsOf(created.id)
    expect(events.map((event) => event.status)).not.toContain('dead')
    expect(events.at(-1)).toMatchObject({ status: 'done', attempts: 1 })
  })

  it('stays settled when a person keeps a late return, also once the customer has the money again', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 60_14n)
    await driveUntil(created.id, inState('settled'))
    await buyTestShares(t, customer.id, { cents: 50_00n })
    await driveUntil(created.id, inState('parked'))

    const kept = await unpark(created.id, { to: 'settled' })
    expect(kept).toMatchObject({ state: 'settled', nextAttemptAt: null })

    // The bank would say again that it came back, and it could be booked now
    await fundTestCustomer(t, customer.id, 100_00n)
    const before = await usdOf(customer.id)
    for (let round = 0; round < 3; round += 1) {
      advance(60 * 60)
      await work()
    }
    expect((await rowOf(created.id)).state).toBe('settled')
    expect(await usdOf(customer.id)).toEqual(before)
  })

  it('is counted as stuck, found by its state, and moved by the script of the runbook', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const stuckBefore = await stuckTransfers(t.db)
    const created = await withdraw(customer.id, 42_17n)
    await driveUntil(created.id, inState('parked'))
    expect(await stuckTransfers(t.db)).toBe(stuckBefore + 1)

    // The runbook's query finds it, with the reason it was parked for
    const found = await t.db.execute<{ id: string; failure_reason: string }>(
      sql`SELECT id, parked_from, failure_reason FROM transfers
           WHERE state = 'parked' AND id = ${created.id}`
    )
    expect(found.rows).toEqual([
      expect.objectContaining({
        id: created.id,
        failure_reason: TRANSFER_REASONS.provider_retries_exhausted,
      }),
    ])

    // The script: lock the row, unpark it with an operator and a reason
    const operator = { type: 'operator', id: 'op_script' } as const
    await withTx(t.db, async (tx) => {
      const transfer = await lockTransfer(tx, created.id)
      await unparkTransfer(tx, transfer!, {
        to: 'failed',
        actor: operator,
        reason: 'PROVIDER_FAILED',
        now: clock,
      })
    })
    expect((await rowOf(created.id)).state).toBe('failed')
    expect(await stuckTransfers(t.db)).toBe(stuckBefore)
    const [audit] = await t.db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'transfers.transfer.unparked'),
          eq(auditLog.entityId, created.id)
        )
      )
    expect(audit).toMatchObject({
      actorId: 'op_script',
      severity: 'high',
    })
  })

  it('never lets a withdrawal parked before screening skip it', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 30_00n)
    await withTx(t.db, async (tx) => {
      const transfer = await lockTransfer(tx, created.id)
      await parkTransfer(tx, transfer!, {
        reason: TRANSFER_REASONS.provider_retries_exhausted,
        now: clock,
      })
    })
    expect((await rowOf(created.id)).parkedFrom).toBe('created')

    for (const to of ['submitting', 'submitted', 'settled'] as const) {
      await expect(unpark(created.id, { to })).rejects.toThrow(
        InvalidTransitionError
      )
    }
    expect((await rowOf(created.id)).state).toBe('parked')

    // Ending it gives the money back
    const failed = await unpark(created.id, {
      to: 'failed',
      reason: 'CANCELLED_BY_STAFF',
    })
    expect(failed).toMatchObject({
      state: 'failed',
      failureReason: 'CANCELLED_BY_STAFF',
      parkedFrom: null,
    })
    expect(await usdOf(customer.id)).toEqual({
      available: 100_00n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('gives a deposit parked after its checks ran out a fresh set of checks, and it goes on', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 45_00n)
    await work()
    // A bank that gives no answer, until the checks run out
    railsProvider.override({
      submitDeposit: () => Promise.reject(new Error('not called')),
      submitPayout: () => Promise.reject(new Error('not called')),
      getTransfer: async (reference) => ({ reference, status: 'pending' }),
    })
    await t.db
      .update(transfers)
      .set({ attempt: MAX_STATUS_CHECKS - 1 })
      .where(eq(transfers.id, created.id))
    const parked = await driveUntil(created.id, inState('parked'))
    expect(parked).toMatchObject({
      parkedFrom: 'submitted',
      failureReason: TRANSFER_REASONS.status_checks_exhausted,
    })

    // The bank answers again. A person sends the deposit back to its checks
    railsProvider.override(undefined)
    const resumed = await unpark(created.id, { to: 'submitted' })
    expect(resumed).toMatchObject({
      state: 'submitted',
      parkedFrom: null,
      failureReason: null,
      attempt: 0,
      resumes: 1,
    })
    expect(resumed.nextAttemptAt).toEqual(clock)

    await work() // the first check of the new round is queued
    expect((await eventsOf(created.id)).at(-1)).toMatchObject({
      type: 'transfer.status_due',
      status: 'pending',
      payload: { attempt: 1 },
    })
    const settled = await driveUntil(created.id, inState('settled'))
    expect(settled.attempt).toBeLessThan(MAX_STATUS_CHECKS)
    expect(await usdOf(customer.id)).toEqual({
      available: 45_00n,
      pending: 0n,
      locked: 0n,
    })
    // The step it took again is not shown twice
    const timeline = await transferTimeline(t.db, settled)
    expect(timeline.map((entry) => entry.title)).toEqual([
      'Deposit requested',
      'Requested from your bank',
      'Money arrived',
    ])
  })

  it('goes nowhere but back or to an end', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 25_00n)
    await work()
    await withTx(t.db, async (tx) => {
      const transfer = await lockTransfer(tx, created.id)
      await parkTransfer(tx, transfer!, {
        reason: TRANSFER_REASONS.provider_retries_exhausted,
        now: clock,
      })
    })

    for (const to of ['created', 'pending', 'parked'] as const) {
      await expect(unpark(created.id, { to })).rejects.toThrow(
        InvalidTransitionError
      )
    }
    // Only a parked transfer leaves parked
    const other = await deposit(customer.id, 26_00n)
    await expect(unpark(other.id, { to: 'created' })).rejects.toThrow(
      InvalidTransitionError
    )
  })
})

describe('the provider key of a hand-over', () => {
  const morgan = { type: 'operator', id: 'op_morgan' } as const

  /** The records the mock bank keeps for one transfer. */
  const bankRecordsOf = (transferId: string) =>
    t.db
      .select()
      .from(mockProviderRecords)
      .where(
        and(
          eq(mockProviderRecords.kind, 'rails'),
          sql`${mockProviderRecords.data}->>'transferId' = ${transferId}`
        )
      )

  /** An outbox event for a transfer, under an id of its own. */
  const eventFor = (transferId: string, type: string): OutboxEvent => ({
    id: 0n,
    eventId: crypto.randomUUID(),
    aggregateType: 'transfer',
    aggregateId: transferId,
    type,
    payload: {},
    attempt: 1,
    requeues: 0,
    createdAt: clock,
  })

  /**
   * The mock bank, which takes the first hand-over and then loses its
   * answer, as a timeout after the bank acted would.
   */
  function bankLosesFirstAnswer() {
    const bank = railsProvider.get()
    let lost = false
    const loseOnce = async <T>(answer: Promise<T>): Promise<T> => {
      const value = await answer
      if (!lost) {
        lost = true
        throw new ProviderError({
          code: 'PROVIDER_TIMEOUT',
          retryable: true,
          provider: 'rails',
        })
      }
      return value
    }
    railsProvider.override({
      submitDeposit: (input) => loseOnce(bank.submitDeposit(input)),
      submitPayout: (input) => loseOnce(bank.submitPayout(input)),
      getTransfer: (reference, now) => bank.getTransfer(reference, now),
    })
  }

  /**
   * A bank that takes the first hand-over and loses the answer, and
   * refuses every later one for good. It breaks the promise a repeated
   * key is given, as a bank that knows no idempotency keys would.
   */
  function bankTakesThenRefuses() {
    const bank = railsProvider.get()
    let tries = 0
    const answer = async <T>(submit: () => Promise<T>): Promise<T> => {
      tries += 1
      if (tries === 1) await submit()
      throw new ProviderError({
        code: tries === 1 ? 'PROVIDER_TIMEOUT' : 'PROVIDER_REJECTED',
        retryable: tries === 1,
        provider: 'rails',
      })
    }
    railsProvider.override({
      submitDeposit: (input) => answer(() => bank.submitDeposit(input)),
      submitPayout: (input) => answer(() => bank.submitPayout(input)),
      getTransfer: (reference, now) => bank.getTransfer(reference, now),
    })
  }

  /** Screens and clears a withdrawal, and holds its payout back. */
  async function clearedOnly(transferId: string) {
    const paused = handlerPausedSwitch('transfer.cleared')
    await setSwitch(t.db, { key: paused, value: true, actor: morgan })
    await workOnce()
    await setSwitch(t.db, { key: paused, value: false, actor: morgan })
    expect((await rowOf(transferId)).state).toBe('submitting')
  }

  /** A bank that refuses every payout for good. */
  function refuseEveryPayout() {
    const bank = railsProvider.get()
    railsProvider.override({
      submitDeposit: (input) => bank.submitDeposit(input),
      submitPayout: () =>
        Promise.reject(
          new ProviderError({
            code: 'PROVIDER_REJECTED',
            retryable: false,
            provider: 'rails',
          })
        ),
      getTransfer: (reference, now) => bank.getTransfer(reference, now),
    })
  }

  /** One run of background work whose transfer handlers try once. */
  const workOnce = () =>
    runBackgroundWork(t.db, {
      budgetMs: 20_000,
      workerId: `test:${crypto.randomUUID()}`,
      handlers: registerTransferHandlers(createHandlerRegistry(), {
        maxAttempts: 1,
      }),
    })

  const resume = (transferId: string) =>
    withTx(t.db, async (tx) => {
      const transfer = await lockTransfer(tx, transferId)
      return unparkTransfer(tx, transfer!, {
        to: transfer!.parkedFrom!,
        actor: morgan,
        now: clock,
      })
    })

  it('names the deposit and not the event, so a re-run under another event reaches one record', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 33_00n)

    // A first run reaches the bank and then rolls back, as after a crash
    // before the commit
    await expect(
      withTx(t.db, async (tx) => {
        await onTransferCreated(tx, eventFor(created.id, 'transfer.created'), {
          maxAttempts: DEFAULT_MAX_ATTEMPTS,
        })
        throw new Error('the app stopped before it committed')
      })
    ).rejects.toThrow('stopped')
    expect((await rowOf(created.id)).state).toBe('created')

    // The real event, under another id, hands it over again
    await work()
    const submitted = await rowOf(created.id)
    expect(submitted.state).toBe('submitted')
    const records = await bankRecordsOf(created.id)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      idempotencyKey: `deposit:${created.id}`,
      reference: submitted.providerReference,
    })
  })

  it('resumes a deposit parked at the hand-over under the same key, and the bank acts once', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 34_00n)
    bankLosesFirstAnswer()
    await workOnce()
    const parked = await rowOf(created.id)
    expect(parked).toMatchObject({
      state: 'parked',
      parkedFrom: 'created',
      providerReference: null,
    })

    // The bank answers again. A person sends the deposit back
    railsProvider.override(undefined)
    expect(await resume(created.id)).toMatchObject({
      state: 'created',
      resumes: 1,
    })
    const settled = await driveUntil(created.id, inState('settled'))
    const records = await bankRecordsOf(created.id)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      idempotencyKey: `deposit:${created.id}`,
      reference: settled.providerReference,
    })
    expect(await usdOf(customer.id)).toEqual({
      available: 34_00n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('parks a payout whose dead hand-over was requeued as one the provider may have', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 45_00n)
    await clearedOnly(created.id)

    // The bank took the payout, and the event died without parking the
    // transfer, as after a worker lost on the last attempt
    await withTx(t.db, async (tx) => {
      const transfer = (await lockTransfer(tx, created.id))!
      await (
        await providerOf(tx, transfer)
      ).submit({ key: `payout:${created.id}`, now: clock })
    })
    expect(await bankRecordsOf(created.id)).toHaveLength(1)
    const [cleared] = (await eventsOf(created.id)).filter(
      (event) => event.type === 'transfer.cleared'
    )
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: DEFAULT_MAX_ATTEMPTS })
      .where(eq(outboxEvents.eventId, cleared.eventId))

    // The customer can no longer be paid, and a person requeues it
    await t.db
      .update(customers)
      .set({ status: 'restricted' })
      .where(eq(customers.id, customer.id))
    await requeueDead(t.db, { eventId: cleared.eventId, actor: morgan })
    await work()

    expect(await rowOf(created.id)).toMatchObject({
      state: 'parked',
      parkedFrom: 'submitting',
      failureReason: TRANSFER_REASONS.customer_not_payable,
    })
    // Its first run after the requeue is attempt 1, yet earlier tries
    // may have reached the provider: the park says so
    expect(
      (await timelineOf(t.db, 'transfer', created.id)).at(-1)
    ).toMatchObject({
      toState: 'parked',
      detail: expect.objectContaining({ providerMayHave: true }),
    })
  })

  it('parks a payout refused on a retry, and never gives the money back by itself', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 36_00n)
    bankTakesThenRefuses()

    const parked = await driveUntil(
      created.id,
      (transfer) => !['created', 'submitting'].includes(transfer.state)
    )
    // The bank has the payout from the first try
    expect(await bankRecordsOf(created.id)).toHaveLength(1)
    expect(parked).toMatchObject({
      state: 'parked',
      parkedFrom: 'submitting',
      failureReason: TRANSFER_REASONS.refused_on_retry,
    })
    expect(
      (await timelineOf(t.db, 'transfer', created.id)).at(-1)
    ).toMatchObject({
      toState: 'parked',
      detail: expect.objectContaining({
        code: 'PROVIDER_REJECTED',
        providerMayHave: true,
      }),
    })
    expect(await usdOf(customer.id)).toEqual({
      available: 64_00n,
      pending: 0n,
      locked: 36_00n,
    })
    expect(await journalsOf(created.id)).toEqual(['withdrawal.locked'])
    expect(transferView(parked)).toMatchObject({
      state: 'processing',
      final: false,
    })
  })

  it('parks a resumed payout again when the bank refuses it on the first try of its new event', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 37_00n)
    bankTakesThenRefuses()
    await workOnce() // screened and cleared
    await workOnce() // the bank takes the payout, and its answer is lost
    expect((await rowOf(created.id)).state).toBe('parked')

    await resume(created.id)
    await workOnce()
    expect(await rowOf(created.id)).toMatchObject({
      state: 'parked',
      failureReason: TRANSFER_REASONS.refused_on_retry,
    })
    expect((await usdOf(customer.id)).locked).toBe(37_00n)
  })

  it('parks a deposit refused on a retry, since the bank may have taken the money', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 38_00n)
    bankTakesThenRefuses()

    const parked = await driveUntil(
      created.id,
      (transfer) => transfer.state !== 'created'
    )
    expect(await bankRecordsOf(created.id)).toHaveLength(1)
    expect(parked).toMatchObject({
      state: 'parked',
      parkedFrom: 'created',
      failureReason: TRANSFER_REASONS.refused_on_retry,
    })
    expect(await journalsOf(created.id)).toEqual([])
  })

  it('parks a resumed deposit again when the bank refuses it on the first try of its new event', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 39_00n)
    bankTakesThenRefuses()
    await workOnce() // the bank takes the deposit, and its answer is lost
    expect((await rowOf(created.id)).state).toBe('parked')

    await resume(created.id)
    await workOnce()
    expect(await rowOf(created.id)).toMatchObject({
      state: 'parked',
      failureReason: TRANSFER_REASONS.refused_on_retry,
    })
  })

  it('parks a payout refused after its dead hand-over was requeued', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 41_00n)
    await clearedOnly(created.id)

    // The event died after a try that may have reached the bank
    const [cleared] = (await eventsOf(created.id)).filter(
      (event) => event.type === 'transfer.cleared'
    )
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: DEFAULT_MAX_ATTEMPTS })
      .where(eq(outboxEvents.eventId, cleared.eventId))
    refuseEveryPayout()
    await requeueDead(t.db, { eventId: cleared.eventId, actor: morgan })
    await work()

    // Its first run after the requeue is attempt 1
    expect(await rowOf(created.id)).toMatchObject({
      state: 'parked',
      failureReason: TRANSFER_REASONS.refused_on_retry,
    })
    expect((await usdOf(customer.id)).locked).toBe(41_00n)
  })

  it('gives the money back when a payout parked before any try is refused on its first', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 42_00n)
    await clearedOnly(created.id)
    const setStatus = (status: 'active' | 'restricted') =>
      t.db
        .update(customers)
        .set({ status })
        .where(eq(customers.id, customer.id))
    await setStatus('restricted')
    await workOnce()
    expect(await rowOf(created.id)).toMatchObject({
      state: 'parked',
      failureReason: TRANSFER_REASONS.customer_not_payable,
    })

    // The customer can be paid again, and the bank refuses. No try came
    // before this one, so the refusal is final
    await setStatus('active')
    refuseEveryPayout()
    await resume(created.id)
    await workOnce()
    expect(await rowOf(created.id)).toMatchObject({
      state: 'failed',
      failureReason: 'PROVIDER_REJECTED',
    })
    expect(await usdOf(customer.id)).toEqual({
      available: 100_00n,
      pending: 0n,
      locked: 0n,
    })
  })

  it('parks a send on chain the custodian refuses on a retry', async () => {
    const customer = await createTestCustomer(t)
    await fundAcusd(customer.id, 50_00n)
    const destination = await anAddress(customer.id)
    const { transfer } = await sendTo(customer.id, destination.id, 21_000000n)
    const custodian = custodyProvider.get()
    let tries = 0
    custodyProvider.override({
      send: async (input) => {
        tries += 1
        if (tries === 1) await custodian.send(input)
        throw new ProviderError({
          code: tries === 1 ? 'PROVIDER_TIMEOUT' : 'PROVIDER_REJECTED',
          retryable: tries === 1,
          provider: 'custody',
        })
      },
      getSend: (reference, now) => custodian.getSend(reference, now),
    })

    const parked = await driveUntil(
      transfer.id,
      ({ state }) => !['created', 'submitting'].includes(state)
    )
    expect(parked).toMatchObject({
      state: 'parked',
      parkedFrom: 'submitting',
      failureReason: TRANSFER_REASONS.refused_on_retry,
    })
    expect((await acusdOf(customer.id)).locked).toBe(21_000000n)
  })

  it('resumes a withdrawal parked at the payout under the same key, and pays out once', async () => {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 100_00n)
    const created = await withdraw(customer.id, 35_00n)
    bankLosesFirstAnswer()
    await workOnce() // screened and cleared
    await workOnce() // the payout reaches the bank, and its answer is lost
    const parked = await rowOf(created.id)
    expect(parked).toMatchObject({
      state: 'parked',
      parkedFrom: 'submitting',
      providerReference: null,
    })
    expect(await bankRecordsOf(created.id)).toHaveLength(1)

    railsProvider.override(undefined)
    expect(await resume(created.id)).toMatchObject({
      state: 'submitting',
      resumes: 1,
    })
    const settled = await driveUntil(created.id, inState('settled'))
    const records = await bankRecordsOf(created.id)
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      idempotencyKey: `payout:${created.id}`,
      reference: settled.providerReference,
    })
    expect(await usdOf(customer.id)).toEqual({
      available: 65_00n,
      pending: 0n,
      locked: 0n,
    })
    expect(await journalsOf(created.id)).toEqual([
      'withdrawal.locked',
      'withdrawal.settled',
    ])
  })
})
