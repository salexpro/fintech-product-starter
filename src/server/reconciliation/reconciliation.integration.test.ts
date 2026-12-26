import { count, eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { priceBand } from '~domain/market/walk'
import {
  DAY_MS,
  utcDayStart,
  type BankStatement,
  type BankStatementLine,
} from '~domain/reconciliation/statement'
import { depositInitiated, depositSettled } from '~domain/ledger/templates'
import { withTx } from '~server/db/client'
import {
  auditLog,
  externalStatementLines,
  externalStatements,
  ledgerEntries,
  ledgerJournals,
  reconBreaks,
  reconMatches,
  reconSources,
  stateTransitions,
  transfers,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { placeOrder } from '~server/orders/place'
import { PROVIDER_ERROR_CODES, ProviderError } from '~server/providers/errors'
import { railsProvider } from '~server/providers/rails'
import {
  statementSandbox,
  statementsProvider,
} from '~server/providers/statements'
import { createDeposit, createWithdrawal } from '~server/transfers/create'
import { lockTransfer, unparkTransfer } from '~server/transfers/moves'
import { runBackgroundWork } from '~server/work/run'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { postJournals as post } from '~test/setup/test-ledger'
import { pgError } from '~test/setup/pg-error'

import { dayFacts, openSource, reconciliationSweeper } from './index'
import { matchLines } from './match'
import { withSource } from './source'

// The ledger against the bank, through the real flows, the real sweeper
// and the mock bank, on a clock moved by hand. Each test has a database
// of its own, since a statement holds everything of its day.

const START = new Date('2026-03-02T10:00:00.000Z')
const MINUTE = 60_000

let t: TestDb
let clock: Date

beforeEach(async () => {
  t = await createTestDb({ poolMax: 10 })
  clock = START
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    // A day here has a deposit and a payout of its money
    depositHoldDays: 0,
    now: () => clock,
  })
})
afterEach(async () => {
  statementsProvider.override(undefined)
  railsProvider.override(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

const advance = (ms: number) => {
  clock = new Date(clock.getTime() + ms)
}
/** To the time of day a statement is out, `days` after today. */
const toMorning = (days = 1) => {
  clock = new Date(utcDayStart(clock).getTime() + days * DAY_MS + 30 * MINUTE)
}

/** Background work until nothing is left at the clock's moment. */
async function work() {
  for (let run = 0; run < 10; run += 1) {
    const result = await runBackgroundWork(t.db, {
      budgetMs: 20_000,
      workerId: `test:${crypto.randomUUID()}`,
    })
    expect(result.failed).toBe(0)
    if (result.outbox.claimed === 0 && result.handled === 0) return result
  }
  throw new Error('Background work did not settle')
}

const sweep = () =>
  reconciliationSweeper.run(t.db, { now: clock, budgetMs: 20_000 })

/** The next round is due now, whatever the last one set. */
const due = () => t.db.update(reconSources).set({ nextRunAt: new Date(0) })

const move = (
  kind: 'deposit' | 'withdrawal',
  customerId: string,
  amount: bigint
) =>
  withTx(t.db, async (tx) => {
    const make = kind === 'deposit' ? createDeposit : createWithdrawal
    const { transfer } = await make(tx, {
      customerId,
      amount,
      fundingSourceId: 'fs_demo_checking',
      actor: { type: 'system' },
      now: clock,
    })
    return transfer
  })

/** A deposit that has settled, both at the bank and in the ledger. */
async function settled(amount: bigint, customerId?: string) {
  const owner = customerId ?? (await createTestCustomer(t)).id
  const transfer = await move('deposit', owner, amount)
  await work()
  advance(MINUTE)
  await work()
  return transfer
}

const rows = {
  breaks: () => t.db.select().from(reconBreaks).orderBy(reconBreaks.openedAt),
  matches: () => t.db.select().from(reconMatches),
  lines: () =>
    t.db
      .select()
      .from(externalStatementLines)
      .orderBy(externalStatementLines.bookedAt),
  statements: () =>
    t.db.select().from(externalStatements).orderBy(externalStatements.sequence),
}
const facts = async () =>
  (await rows.breaks()).map((row) => `${row.type}:${row.state}`).sort()
const journalCount = async () =>
  (await t.db.select({ n: count() }).from(ledgerJournals))[0].n

/** The proofs of every day, as someone who is no customer reads them. */
const proofs = async () =>
  (
    await dayFacts(t.db, await rows.statements(), {
      viewerId: 'nobody',
      now: clock,
    })
  ).map((day) => day.summary)

const day = (number: number, hour = 0) =>
  new Date(Date.UTC(2026, 2, number, hour))

const line = (over: Partial<BankStatementLine> = {}): BankStatementLine => ({
  id: `line-${crypto.randomUUID()}`,
  direction: 'in',
  amount: 10_00n,
  kind: 'other',
  bookedAt: day(2, 12),
  valueDate: null,
  providerReference: null,
  ourReference: null,
  description: null,
  ...over,
})

/** Statement `sequence` covers 1 March plus that many days. */
function statement(
  sequence: number,
  lines: BankStatementLine[] = [],
  over: Partial<BankStatement> = {}
): BankStatement {
  const opening = over.opening ?? 0n
  return {
    id: `st-${sequence}`,
    sequence,
    asset: 'USD',
    periodStart: day(1 + sequence),
    periodEnd: day(2 + sequence),
    opening,
    closing: lines.reduce(
      (sum, one) => sum + (one.direction === 'in' ? one.amount : -one.amount),
      opening
    ),
    lines,
    ...over,
  }
}

/** A bank that answers with these, by the number that was asked for. */
const publish = (...list: BankStatement[]) =>
  statementsProvider.override({
    nextStatement: ({ afterSequence }) =>
      Promise.resolve(
        list.find((one) => one.sequence > (afterSequence ?? 0)) ?? null
      ),
  })

describe('importing statements', () => {
  it('imports the same statement twice and writes once', async () => {
    const same = statement(1, [line()])
    // A bank that sends the last statement again when there is no newer
    statementsProvider.override({ nextStatement: () => Promise.resolve(same) })
    await sweep()
    await due()
    expect(await sweep()).toEqual({ handled: 0, stuck: 0 })
    expect(await rows.statements()).toHaveLength(1)
    expect(await rows.lines()).toHaveLength(1)
    expect(await rows.breaks()).toHaveLength(1)
  })

  it('refuses changed content, a sequence gap, and lines that do not add up', async () => {
    const good = statement(1, [line()])
    publish(good)
    await sweep()

    const refusedWith = async (next: BankStatement, code: string) => {
      statementsProvider.override({
        nextStatement: () => Promise.resolve(next),
      })
      await due()
      expect(await sweep()).toMatchObject({ stuck: 1 })
      const [source] = await t.db.select().from(reconSources)
      expect(source.lastError).toBe(code)
      expect(await rows.statements()).toHaveLength(1)
      expect(await rows.lines()).toHaveLength(1)
    }
    const next = { opening: 10_00n }
    await refusedWith(
      { ...good, lines: [line({ amount: 11_00n })], closing: 11_00n },
      'STATEMENT_CONTENT_CHANGED'
    )
    await refusedWith(statement(3, [], next), 'STATEMENT_SEQUENCE_GAP')
    await refusedWith(
      statement(2, [], { ...next, closing: 10_01n }),
      'STATEMENT_LINES_DO_NOT_ADD_UP'
    )
    // A line that is on an earlier statement already
    await refusedWith(
      statement(2, [{ ...good.lines[0], bookedAt: day(3, 1) }], next),
      'STATEMENT_LINES_INVALID'
    )
    // The same refusal again is one audit row, and a good one goes on
    await refusedWith(
      statement(2, [{ ...good.lines[0], bookedAt: day(3, 1) }], next),
      'STATEMENT_LINES_INVALID'
    )
    const said = await t.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'reconciliation.statement.refused'))
    expect(said).toHaveLength(4)
    expect(said.every((row) => row.severity === 'high')).toBe(true)

    publish(statement(2, [], next))
    await due()
    expect(await sweep()).toEqual({ handled: 1, stuck: 0 })
  })

  it('tries a bank that is down again, with a growing wait, and says so after 36 hours', async () => {
    statementsProvider.override({
      nextStatement: () =>
        Promise.reject(
          new ProviderError({
            code: PROVIDER_ERROR_CODES.unavailable,
            retryable: true,
          })
        ),
    })
    expect(await sweep()).toEqual({ handled: 0, stuck: 0 })
    const [source] = await t.db.select().from(reconSources)
    expect(source).toMatchObject({
      lastError: 'PROVIDER_UNAVAILABLE',
      failures: 1,
    })
    expect(source.nextRunAt.getTime()).toBeGreaterThan(clock.getTime())
    // Before then nothing is asked
    await sweep()
    expect((await t.db.select().from(reconSources))[0].failures).toBe(1)
    advance(37 * 60 * MINUTE)
    expect(await sweep()).toEqual({ handled: 0, stuck: 1 })
  })

  it('keeps the words of the bank short and without account numbers', async () => {
    publish(
      statement(1, [
        line({ description: 'Transfer from 1234567890123 thanks' }),
      ])
    )
    await sweep()
    expect((await rows.lines())[0].description).toBe(
      'Transfer from **** thanks'
    )
  })
})

describe('a day that agrees', () => {
  it('matches deposits, payouts and returns of every kind', async () => {
    const customer = await createTestCustomer(t)
    await settled(500_00n, customer.id)
    await move('withdrawal', customer.id, 120_00n)
    // Sent back before it settles, and sent back after it did
    await move('deposit', customer.id, 40_13n)
    await move('withdrawal', customer.id, 30_14n)
    for (let round = 0; round < 6; round += 1) {
      await work()
      advance(MINUTE)
    }
    const before = await journalCount()
    toMorning()
    await work()

    expect(await rows.breaks()).toEqual([])
    const matches = await rows.matches()
    expect(matches.map((match) => match.rule).sort()).toEqual([
      'bank_reference',
      'bank_reference',
      'bank_reference',
      'bank_reference',
      'in_and_out',
      'in_and_out',
    ])
    expect(await proofs()).toMatchObject([
      {
        status: 'clean',
        proof: { bank: '380.00', ledger: '380.00', difference: '0.00' },
      },
    ])
    expect(await journalCount()).toBe(before)
  })

  it('matches buy and sell settlements', async () => {
    const customer = await createTestCustomer(t)
    await settled(2_000_00n, customer.id)
    const order = (side: 'buy' | 'sell') =>
      withTx(t.db, (tx) =>
        placeOrder(tx, {
          customerId: customer.id,
          symbol: 'ACME',
          side,
          type: 'limit',
          quantity: 1_333_333n,
          limitPrice: priceBand('ACME')[side === 'buy' ? 'high' : 'low'],
          now: clock,
          actor: { type: 'system' },
          trigger: 'manual',
        })
      )
    await order('buy')
    for (let round = 0; round < 3; round += 1) {
      await work()
      advance(MINUTE)
    }
    await order('sell')
    for (let round = 0; round < 3; round += 1) {
      await work()
      advance(MINUTE)
    }
    toMorning()
    await work()
    expect(await rows.breaks()).toEqual([])
    expect((await rows.matches()).map((match) => match.rule).sort()).toEqual([
      'bank_reference',
      'broker_fill',
      'broker_fill',
    ])
    // Each dated by its fill, and not by when its journal was written
    expect((await proofs())[0]).toMatchObject({
      status: 'clean',
      proof: { difference: '0.00' },
    })
  })

  it('explains a movement that crosses midnight as in flight', async () => {
    const customer = await createTestCustomer(t)
    clock = new Date('2026-03-02T23:59:30.000Z')
    // The bank books it before midnight, and the app hears of it after
    const transfer = await move('deposit', customer.id, 80_00n)
    await work()
    advance(MINUTE)
    await work()
    const [{ settledAt }] = await t.db
      .select()
      .from(transfers)
      .where(eq(transfers.id, transfer.id))
    expect(settledAt!.getTime()).toBeGreaterThan(day(3).getTime())
    clock = new Date('2026-03-04T00:20:00.000Z')
    await work()
    expect(await proofs()).toMatchObject([
      {
        status: 'clean',
        proof: {
          bank: '80.00',
          ledger: '0.00',
          difference: '80.00',
          inFlight: '80.00',
          unexplained: '0.00',
        },
      },
      { status: 'clean', proof: { difference: '0.00', inFlight: '0.00' } },
    ])
  })
})

describe('a day that does not agree', () => {
  it('finds each fault of the bank, and the proof adds up on every day after', async () => {
    const customer = await createTestCustomer(t)
    for (const cents of [100_18n, 200_21n, 300_22n, 400_23n, 500_19n]) {
      await settled(cents, customer.id)
    }
    const sandbox = statementSandbox()!
    await sandbox.addLine({
      direction: 'in',
      amount: 75_00n,
      bookedAt: clock,
    })
    const before = await journalCount()
    toMorning()
    await work()
    // The late one and the two missing ones are still in their grace
    expect(await facts()).toEqual([
      'amount_differs:open',
      'duplicate_at_bank:open',
      'unknown_at_bank:open',
      'unknown_at_bank:open',
    ])
    for (let morning = 0; morning < 4; morning += 1) {
      toMorning()
      await work()
      for (const { proof } of await proofs()) {
        expect(proof.unexplained).toBe('0.00')
      }
    }
    expect(await facts()).toEqual([
      'amount_differs:open',
      'duplicate_at_bank:open',
      'not_at_bank:open',
      'not_at_bank:open',
      'unknown_at_bank:open',
      'unknown_at_bank:open',
    ])
    // The day booked a day late was matched, and only the first day and
    // no day after it carries the breaks
    const days = await proofs()
    expect(days.map((one) => one.status)).toEqual([
      'open',
      // Nothing of their own, and the breaks are still in their sums
      'carried',
      'carried',
      'carried',
      'carried',
    ])
    // -1.00 +200.21 +300.22 -300.22 -500.19 +75.00
    expect(days[4].proof).toMatchObject({
      difference: '-225.98',
      openBreaks: '-225.98',
    })
    expect(await journalCount()).toBe(before)
    // Each break opened with its move in the log and its audit row
    const [moves] = await t.db
      .select({ n: count() })
      .from(stateTransitions)
      .where(eq(stateTransitions.aggregateType, 'recon_break'))
    expect(moves.n).toBe(6)
  })

  it('opens no break while a statement is missing, or before the grace ends', async () => {
    await settled(50_19n)
    toMorning(3)
    // Three statements: the day itself and two of its three days of grace
    await work()
    expect(await rows.statements()).toHaveLength(3)
    expect(await rows.breaks()).toEqual([])

    // A week on, and the bank has published nothing more
    publish()
    clock = new Date(clock.getTime() + 7 * DAY_MS)
    await due()
    expect(await sweep()).toEqual({ handled: 0, stuck: 1 })
    expect(await rows.breaks()).toEqual([])

    statementsProvider.override(undefined)
    await due()
    await sweep()
    expect(await facts()).toEqual(['not_at_bank:open'])
  })

  it('clears a break when its transfer is resolved', async () => {
    // Sent back after the customer spent it: the bank took it, and the
    // ledger could not
    const customer = await createTestCustomer(t)
    const deposit = await settled(600_14n, customer.id)
    await move('withdrawal', customer.id, 560_00n)
    for (let round = 0; round < 4; round += 1) {
      await work()
      advance(MINUTE)
    }
    toMorning()
    await work()
    expect(await rows.breaks()).toMatchObject([
      {
        type: 'not_in_ledger',
        state: 'open',
        transferId: deposit.id,
        customerId: customer.id,
        bankAmount: -600_14n,
      },
    ])

    await fundTestCustomer(t, customer.id, 600_00n)
    await withTx(t.db, async (tx) => {
      const parked = await lockTransfer(tx, deposit.id)
      expect(parked!.state).toBe('parked')
      await unparkTransfer(tx, parked!, {
        to: 'returned',
        actor: { type: 'operator', id: 'staff' },
        now: clock,
      })
    })
    advance(16 * MINUTE)
    await work()
    expect(await facts()).toEqual(['not_in_ledger:cleared'])
  })

  it('learns that the amounts differ once the ledger books the other side', async () => {
    const customer = await createTestCustomer(t)
    const transfer = await settled(90_00n, customer.id)
    const [{ providerReference }] = await t.db
      .select()
      .from(transfers)
      .where(eq(transfers.id, transfer.id))
    await t.db
      .update(transfers)
      .set({ providerReference: null })
      .where(eq(transfers.id, transfer.id))
    publish(
      statement(1, [
        line({ kind: 'deposit', amount: 89_00n, providerReference }),
      ])
    )
    await due()
    await sweep()
    expect(await facts()).toEqual(['unknown_at_bank:open'])

    await t.db
      .update(transfers)
      .set({ providerReference })
      .where(eq(transfers.id, transfer.id))
    await due()
    expect(await sweep()).toMatchObject({ handled: 1 })
    expect(await rows.breaks()).toMatchObject([
      {
        type: 'amount_differs',
        bankAmount: 89_00n,
        ledgerAmount: 90_00n,
        transferId: transfer.id,
      },
    ])
    await due()
    expect(await sweep()).toMatchObject({ handled: 0 })
  })

  it('sees a return after the return window closed', async () => {
    const customer = await createTestCustomer(t)
    const transfer = await settled(150_00n, customer.id)
    // Two hours on, the hour of the mock bank's return window is over
    advance(2 * 60 * MINUTE)
    await work()
    const [row] = await t.db
      .select()
      .from(transfers)
      .where(eq(transfers.id, transfer.id))
    expect(row).toMatchObject({ state: 'settled', nextAttemptAt: null })
    await statementSandbox()!.addLine({
      kind: 'return',
      direction: 'out',
      amount: 150_00n,
      bookedAt: new Date(clock.getTime() + 3 * DAY_MS),
      providerReference: row.providerReference,
    })
    for (let morning = 0; morning < 4; morning += 1) {
      toMorning()
      await work()
    }
    expect(await rows.breaks()).toMatchObject([
      { type: 'not_in_ledger', state: 'open', transferId: transfer.id },
    ])

    // The runbook's step: have the bank asked once more
    railsProvider.override({
      ...railsProvider.get(),
      getTransfer: (reference) =>
        Promise.resolve({ reference, status: 'returned' }),
    })
    await t.db
      .update(transfers)
      .set({ nextAttemptAt: clock })
      .where(eq(transfers.id, transfer.id))
    await work()
    advance(16 * MINUTE)
    await work()
    expect(await facts()).toEqual(['not_in_ledger:cleared'])
  })
})

describe('a bank connected to a ledger with a history', () => {
  /** Ten days with three deposits each, and no statement of any. */
  async function history() {
    publish()
    const customer = await createTestCustomer(t)
    for (let days = 0; days < 10; days += 1) {
      for (let n = 0; n < 3; n += 1) {
        await move('deposit', customer.id, 100_00n)
      }
      await work()
      advance(MINUTE)
      await work()
      toMorning()
    }
    return customer
  }
  /** The statements of 12 March and the days after it. */
  const from12March = (opening: bigint, days = 6) =>
    Array.from({ length: days }, (_, index) =>
      statement(11 + index, [], { opening })
    )

  it('opens no break for what the opening balance has, and still finds what is missing since', async () => {
    const customer = await history()
    publish(...from12March(3_000_00n))
    // One the bank never books, on the first day it is asked about
    await move('deposit', customer.id, 50_00n)
    await work()
    advance(MINUTE)
    await work()
    toMorning(5)
    await work()
    expect(await rows.breaks()).toMatchObject([
      { type: 'not_at_bank', ledgerAmount: 50_00n },
    ])
    for (const day of await proofs()) {
      expect(day).toMatchObject({
        proof: {
          bank: '3000.00',
          ledger: '3050.00',
          difference: '-50.00',
          inFlight: '0.00',
          openBreaks: '-50.00',
          unexplained: '0.00',
          atOpening: '0.00',
        },
      })
    }
  })

  it('says by how much the opening balance and the ledger differed, on every day', async () => {
    await history()
    publish(...from12March(2_940_00n))
    toMorning(5)
    await work()
    expect(await rows.breaks()).toEqual([])
    const days = await proofs()
    expect(days.length).toBeGreaterThan(4)
    for (const day of days) {
      expect(day).toMatchObject({
        status: 'unexplained',
        openBreaks: 0,
        proof: {
          difference: '-60.00',
          inFlight: '0.00',
          openBreaks: '0.00',
          unexplained: '-60.00',
          atOpening: '-60.00',
        },
      })
    }
  })
})

describe('a break somebody has ended already', () => {
  const end = (id: string) =>
    t.db
      .update(reconBreaks)
      .set({
        state: 'resolved',
        reason: 'EXPLAINED_OUTSIDE',
        resolvedBy: 'staff',
        endedAt: clock,
      })
      .where(eq(reconBreaks.id, id))

  /** A deposit no statement has, accepted, and then booked for `cents`. */
  async function acceptedAndThen(cents: bigint) {
    const customer = await createTestCustomer(t)
    const transfer = await settled(100_00n, customer.id)
    const [{ providerReference }] = await t.db
      .select()
      .from(transfers)
      .where(eq(transfers.id, transfer.id))
    const quiet = (days: number) =>
      Array.from({ length: days }, (_, index) => statement(index + 1))
    publish(...quiet(4))
    toMorning(5)
    await due()
    await sweep()
    const [missing] = await rows.breaks()
    expect(missing).toMatchObject({ type: 'not_at_bank', state: 'open' })
    await end(missing.id)
    const came = line({
      kind: 'deposit',
      amount: cents,
      bookedAt: day(6, 12),
      providerReference,
    })
    publish(...quiet(4), statement(5, [came]))
    toMorning()
    await due()
    await sweep()
    return { missing, providerReference, quiet, came }
  }

  it('opens one for the other amount, and the proof has both', async () => {
    const { missing } = await acceptedAndThen(40_00n)
    expect(await rows.breaks()).toMatchObject([
      { id: missing.id, state: 'resolved', ledgerAmount: 100_00n },
      {
        type: 'amount_differs',
        state: 'open',
        bankAmount: 40_00n,
        journalId: null,
      },
    ])
    toMorning(7)
    await due()
    // Nothing changes by waiting
    expect(await sweep()).toMatchObject({ handled: 0 })
    const last = async () => (await proofs()).at(-1)!
    expect(await last()).toMatchObject({
      status: 'open',
      proof: {
        difference: '-60.00',
        openBreaks: '40.00',
        accepted: '-100.00',
        unexplained: '0.00',
      },
    })
    await end((await rows.breaks())[1].id)
    expect(await last()).toMatchObject({
      status: 'accepted',
      proof: { accepted: '-60.00', unexplained: '0.00' },
    })
  })

  it('stays as it was ended when more becomes known about its line', async () => {
    const customer = await createTestCustomer(t)
    const transfer = await settled(100_00n, customer.id)
    const ofIt = eq(transfers.id, transfer.id)
    const [{ providerReference }] = await t.db
      .select()
      .from(transfers)
      .where(ofIt)
    await t.db.update(transfers).set({ providerReference: null }).where(ofIt)
    publish(
      statement(1, [
        line({ kind: 'deposit', amount: 40_00n, providerReference }),
      ])
    )
    await due()
    await sweep()
    const [unknown] = await rows.breaks()
    await end(unknown.id)
    const [before] = await rows.breaks()
    // Now the line is known, and the ledger has another amount
    await t.db.update(transfers).set({ providerReference }).where(ofIt)
    await due()
    expect(await sweep()).toMatchObject({ handled: 0 })
    expect(await rows.breaks()).toEqual([before])
  })

  it('joins the break of a journal that is still open, with both sides', async () => {
    const customer = await createTestCustomer(t)
    const transfer = await settled(100_00n, customer.id)
    const [{ providerReference }] = await t.db
      .select()
      .from(transfers)
      .where(eq(transfers.id, transfer.id))
    const quiet = Array.from({ length: 4 }, (_, index) => statement(index + 1))
    publish(...quiet)
    toMorning(5)
    await due()
    await sweep()
    const [missing] = await rows.breaks()
    publish(
      ...quiet,
      statement(5, [
        line({
          kind: 'deposit',
          amount: 99_00n,
          bookedAt: day(6, 12),
          providerReference,
        }),
      ])
    )
    toMorning()
    await due()
    await sweep()
    expect(await rows.breaks()).toMatchObject([
      {
        id: missing.id,
        type: 'amount_differs',
        state: 'open',
        bankAmount: 99_00n,
        journalId: missing.journalId,
        ledgerAmount: 100_00n,
      },
    ])
  })

  it('matches the exact amount, and calls the wrong one a second line once it comes', async () => {
    const { providerReference, quiet, came } = await acceptedAndThen(40_00n)
    const right = line({
      kind: 'deposit',
      amount: 100_00n,
      bookedAt: day(7, 12),
      providerReference,
    })
    publish(
      ...quiet(4),
      statement(5, [came]),
      statement(6, [right], { opening: 40_00n })
    )
    toMorning()
    await due()
    await sweep()
    expect(await facts()).toEqual([
      'duplicate_at_bank:open',
      'not_at_bank:resolved',
    ])
    expect(await rows.matches()).toHaveLength(1)
    expect((await proofs()).at(-1)!.proof).toMatchObject({
      difference: '40.00',
      openBreaks: '40.00',
      accepted: '0.00',
    })
  })
})

describe('a break the last check should have opened', () => {
  it('shows as not explained until it is there, however late the next check is', async () => {
    const customer = await createTestCustomer(t)
    await settled(50_19n, customer.id)
    toMorning(5)
    await work()
    expect(await facts()).toEqual(['not_at_bank:open'])
    const first = async () => (await proofs())[0]
    expect((await first()).status).toBe('open')

    // As a bug would leave it
    await t.db.delete(reconBreaks)
    // Just after the check, with the next one due, and with it long late
    for (const minutes of [1, 16, 5 * 60, 48 * 60]) {
      advance(minutes * MINUTE)
      expect(await first(), `${minutes} minutes on`).toMatchObject({
        status: 'unexplained',
        proof: { unexplained: '-50.19' },
      })
    }
    // The next check opens it again
    await due()
    await sweep()
    expect((await first()).status).toBe('open')
  })

  it('waits for the next check when the ledger books something late', async () => {
    const customer = await createTestCustomer(t)
    await settled(10_00n, customer.id)
    toMorning(6)
    await work()
    const [transfer] = await t.db.select().from(transfers)
    // Written now, and dated by a record of five days ago
    const [late] = await t.db
      .insert(transfers)
      .values({ ...transfer, id: undefined, providerReference: 'late' })
      .returning()
    await withTx(t.db, async (tx) => {
      const deposit = {
        transferId: late.id,
        customerId: customer.id,
        amount: late.amount,
      }
      await post(tx, depositInitiated(deposit))
      await post(tx, depositSettled(deposit))
    })
    advance(MINUTE)
    expect((await proofs())[0].status).toBe('waiting')
    await due()
    await sweep()
    expect((await proofs())[0].status).toBe('open')
  })

  it('counts no check that was cut off', async () => {
    publish(statement(1, [line({ bookedAt: day(2, 1) })]))
    clock = day(9, 1)
    await openSource(t.db, clock)
    const { importNext } = await import('./import')
    await importNext(t.db, null, clock)
    expect((await proofs())[0].status).toBe('waiting')
    await sweep()
    expect((await proofs())[0].status).toBe('open')
  })
})

describe('runs that overlap or stop', () => {
  /** A hundred deposits' worth of lines nobody knows, and one known. */
  const many = (n: number) =>
    Array.from({ length: n }, (_, index) =>
      line({ bookedAt: new Date(day(2, 1).getTime() + index) })
    )

  it('two runs at once match once', async () => {
    const customer = await createTestCustomer(t)
    for (let index = 0; index < 5; index += 1) {
      await settled(20_00n, customer.id)
    }
    toMorning()
    const runs = await Promise.all([sweep(), sweep(), sweep(), sweep()])
    // Whoever was turned away left the rest to the others
    await due()
    await sweep()
    expect(await rows.statements()).toHaveLength(1)
    expect(await rows.matches()).toHaveLength(5)
    expect(await rows.breaks()).toEqual([])
    expect(runs.reduce((sum, run) => sum + run.handled, 0)).toBeLessThanOrEqual(
      6
    )
  })

  it('leaves the work to a run that holds the source', async () => {
    await openSource(t.db, clock)
    publish(statement(1, [line()]))
    await withTx(t.db, async (tx) => {
      await tx.select().from(reconSources).for('update')
      expect(await sweep()).toMatchObject({ handled: 0 })
    })
    expect(await sweep()).toMatchObject({ handled: 2 })
  })

  it('resumes after a run stopped between batches', async () => {
    // Two pages of lines, and the run ends after the first
    const lines = many(700)
    publish(statement(1, lines))
    await openSource(t.db, clock)
    const { importNext } = await import('./import')
    expect(await importNext(t.db, null, clock)).toMatchObject({
      outcome: 'imported',
      sequence: 1,
    })
    const first = await withSource(t.db, (tx) => matchLines(tx, null, clock))
    expect(first).toMatchObject({ changed: 500 })
    expect(await rows.breaks()).toHaveLength(500)

    expect(await sweep()).toMatchObject({ handled: 200 })
    expect(await rows.breaks()).toHaveLength(700)
    await due()
    expect(await sweep()).toMatchObject({ handled: 0 })
  })

  it('does nothing with no time left, and stays due', async () => {
    publish(statement(1, [line()]))
    await reconciliationSweeper.run(t.db, { now: clock, budgetMs: 0 })
    expect(await rows.statements()).toEqual([])
    expect(await sweep()).toMatchObject({ handled: 2 })
  })

  it('opens only what it looked for lines of, one page at a time', async () => {
    // More overdue journals than a page, and the line of the last one is
    // in and not matched yet
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 1_00n)
    await t.db.execute(sql`
      with made as (
        insert into transfers (customer_id, kind, rail, asset, amount, state,
                               funding_source_id, provider_reference, settled_at)
        select ${customer.id}, 'deposit', 'bank', 'USD', 100, 'settled', 'fs', 'many-' || g,
               timestamptz '2026-03-02T10:00:00Z' + g * interval '1 second'
          from generate_series(1, 501) g returning id
      ), posted as (
        insert into ledger_journals (kind, reference, uniq_hash)
        select 'deposit.settled', id::text, encode(sha256(id::text::bytea), 'hex')
          from made returning id
      )
      insert into ledger_entries (journal_id, account_id, asset, bucket, direction, amount)
      select posted.id, a.id, 'USD', bucket, direction, 100
        from posted, ledger_accounts a,
             (values ('available', 'debit'), ('pending', 'credit')) v (bucket, direction)
       where a.code = 'plat:bank'`)
    publish(
      statement(1, [
        line({ kind: 'deposit', amount: 1_00n, providerReference: 'many-501' }),
      ])
    )
    const { importNext } = await import('./import')
    const { openMissing } = await import('./match')
    await openSource(t.db, clock)
    await importNext(t.db, null, clock)

    // The first page: its first journal gets a match while it is open,
    // so the 501st moves up into the second read of the page
    const matched = line({
      kind: 'deposit',
      amount: 1_00n,
      providerReference: 'many-1',
      bookedAt: day(3, 1),
    })
    publish(statement(2, [matched], { opening: 1_00n }))
    await importNext(t.db, 1, clock)
    const first = await withSource(t.db, (tx) => openMissing(tx, day(9), clock))
    expect(first).toEqual({ changed: 500, more: true })
    expect(await rows.breaks()).toHaveLength(499)
    await withSource(t.db, (tx) => openMissing(tx, day(9), clock))
    expect(await rows.breaks()).toHaveLength(499)
    expect(await rows.matches()).toHaveLength(2)
  })

  it('takes a line that arrived meanwhile before it calls a journal missing', async () => {
    const customer = await createTestCustomer(t)
    await settled(33_00n, customer.id)
    toMorning(6)
    const { importNext } = await import('./import')
    const { openMissing } = await import('./match')
    await due()
    let next = await importNext(t.db, null, clock)
    while (next.outcome === 'imported') {
      next = await importNext(t.db, next.sequence, clock)
    }
    // The other run has not matched the lines it brought in yet
    await withSource(t.db, (tx) => openMissing(tx, day(8), clock))
    expect(await rows.breaks()).toEqual([])
    expect(await rows.matches()).toHaveLength(1)
  })
})

describe('what the database holds on its own', () => {
  async function twoSides() {
    const customer = await createTestCustomer(t)
    await fundTestCustomer(t, customer.id, 50_00n)
    publish(
      statement(1, [
        line({ id: 'less', amount: 49_00n }),
        line({ id: 'same', amount: 50_00n }),
        line({ id: 'out', amount: 50_00n, direction: 'out' }),
      ])
    )
    await sweep()
    const [journal] = await t.db
      .select({ id: ledgerJournals.id })
      .from(ledgerJournals)
      .where(eq(ledgerJournals.kind, 'deposit.settled'))
    const ids = new Map(
      (await rows.lines()).map((row) => [row.providerLineId, row.id])
    )
    const match = (
      name: string,
      to: { journalId?: string; offsetLineId?: string }
    ) =>
      t.db
        .insert(reconMatches)
        .values({ lineId: ids.get(name)!, rule: 'bank_reference', ...to })
    return { journal, ids, match }
  }

  it('the database refuses unequal matches', async () => {
    const { journal, ids, match } = await twoSides()
    for (const attempt of [
      match('less', { journalId: journal.id }),
      match('out', { journalId: journal.id }),
      match('less', { offsetLineId: ids.get('out') }),
    ]) {
      expect((await pgError(attempt)).constraint).toBe('recon_matches_exact')
    }
    await match('same', { journalId: journal.id })
    // A line and a journal are used once
    expect(
      (await pgError(match('same', { offsetLineId: ids.get('out') }))).code
    ).toBe('23505')
    expect(await rows.matches()).toHaveLength(1)
  })

  it('what the bank said cannot be edited, and a break has its reason exactly when a person ended it', async () => {
    await twoSides()
    for (const table of ['external_statements', 'external_statement_lines']) {
      const attempt = t.db.execute(sql`DELETE FROM ${sql.identifier(table)}`)
      expect((await pgError(attempt)).message).toMatch(/append-only/)
    }
    const attempt = t.db
      .update(reconBreaks)
      .set({ state: 'resolved', endedAt: clock })
    expect((await pgError(attempt)).constraint).toBe(
      'recon_breaks_resolved_check'
    )
  })

  it('books at most one entry of cash at the bank in a journal', async () => {
    // What makes one line one journal (bankMovements)
    const customer = await createTestCustomer(t)
    await settled(60_00n, customer.id)
    const entries = await t.db
      .select({ n: count() })
      .from(ledgerEntries)
      .where(
        sql`${ledgerEntries.bucket} = 'available' and ${ledgerEntries.accountId} = (select id from ledger_accounts where code = 'plat:bank')`
      )
      .groupBy(ledgerEntries.journalId)
    expect(entries.every((row) => row.n === 1)).toBe(true)
  })
})
