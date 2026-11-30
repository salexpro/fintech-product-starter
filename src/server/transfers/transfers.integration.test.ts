import { and, eq, isNotNull, lt, sql } from 'drizzle-orm'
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
import { customerAccountCode } from '~domain/ledger/accounts'
import { DEFAULT_MAX_ATTEMPTS } from '~domain/outbox/events'
import { displayStateOf } from '~domain/transfers/display'
import { failureCodeOf } from '~domain/transfers/failure'
import { TRANSFER_REASONS } from '~domain/transfers/reasons'
import { MAX_STATUS_CHECKS } from '~domain/transfers/schedule'
import { overrideScreening } from '~server/compliance/screening'
import { withTx } from '~server/db/client'
import {
  auditLog,
  ledgerBalances,
  ledgerJournals,
  outboxEvents,
  transfers,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { balanceOf, customerBalances, health } from '~server/ledger'
import { append } from '~server/outbox/append'
import { railsProvider } from '~server/providers/rails'
import { runBackgroundWork } from '~server/work/run'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import {
  createDeposit,
  createWithdrawal,
  type CreateTransferResult,
} from './create'
import { onScreeningReleased } from './handlers'
import type { Transfer } from './moves'
import { isTransferClosed, transferTimeline, transferView } from './read'

// A deposit and a withdrawal from the request to the end, through the
// real outbox, the real sweepers and the mock bank. The app's clock is
// moved by hand. Whether a row is due is decided on the database's own
// clock, so a test makes a transfer's waits due by setting them to now.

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
})

// After every scenario: nothing out of balance, and no customer below zero
afterEach(async () => {
  const report = await health(t.db)
  expect(report).toMatchObject({
    ok: true,
    assetImbalances: [],
    unbalancedJournals: [],
    balanceMismatches: [],
  })
  const negative = await t.db
    .select()
    .from(ledgerBalances)
    .where(
      and(
        eq(ledgerBalances.accountKind, 'customer'),
        lt(ledgerBalances.amount, 0n)
      )
    )
  expect(negative).toEqual([])
})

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
    .set({ nextAttemptAt: sql`now()` })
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

const eventsOf = (transferId: string) =>
  t.db
    .select()
    .from(outboxEvents)
    .where(eq(outboxEvents.aggregateId, transferId))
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

  it('stops asking about a settled deposit once a return can no longer come', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 40_00n)
    await driveUntil(created.id, inState('settled'))

    advance(301)
    const done = await driveUntil(
      created.id,
      (transfer) => transfer.nextAttemptAt === null
    )
    expect(done.state).toBe('settled')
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
  })

  it('is parked when it comes back after the customer spent the money, and the ledger stays as it was', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 60_14n)
    await driveUntil(created.id, inState('settled'))

    // Most of it goes out again before the bank takes it back
    const spending = await withdraw(customer.id, 50_00n)
    await driveUntil(spending.id, inState('settled'))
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

  it('is parked when the outbox gave up on one of its events', async () => {
    const customer = await createTestCustomer(t)
    const created = await deposit(customer.id, 20_00n)
    await t.db
      .update(outboxEvents)
      .set({ status: 'dead', attempts: DEFAULT_MAX_ATTEMPTS })
      .where(eq(outboxEvents.aggregateId, created.id))

    await work()
    const parked = await rowOf(created.id)
    expect(parked).toMatchObject({
      state: 'parked',
      failureReason: TRANSFER_REASONS.background_work_gave_up,
    })
    expect(transferView(parked).state).toBe('processing')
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
        { path: 'amount', message: 'The largest withdrawal is 10000.00 USD.' },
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
    const once = (): Promise<CreateTransferResult> =>
      withTx(t.db, (tx) =>
        createWithdrawal(tx, {
          customerId: customer.id,
          amount: 30_00n,
          fundingSourceId: 'fs_demo_savings',
          actor: jordan,
          now: clock,
          idempotencyKey: key,
        })
      )

    const [first, second] = await Promise.all([once(), once()])
    expect(second.transfer.id).toBe(first.transfer.id)
    expect([first.replayed, second.replayed].sort()).toEqual([false, true])
    expect((await usdOf(customer.id)).locked).toBe(30_00n)

    await expect(
      withTx(t.db, (tx) =>
        createWithdrawal(tx, {
          customerId: customer.id,
          amount: 31_00n,
          fundingSourceId: 'fs_demo_savings',
          actor: jordan,
          now: clock,
          idempotencyKey: key,
        })
      )
    ).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_CONFLICT' })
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
          createdAt: clock,
        })
      )
    ).rejects.toThrow(/another hold/)
    expect((await rowOf(created.id)).state).toBe('held')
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
