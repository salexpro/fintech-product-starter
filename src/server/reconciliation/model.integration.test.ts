import { and, eq, gte, lt, sql } from 'drizzle-orm'
import fc from 'fast-check'
import { afterEach, expect, it } from 'vitest'

import { tradeSettled } from '~domain/ledger/templates'
import { formatDecimal } from '~domain/money/decimal'
import {
  signedAmount,
  type BankStatement,
  type BankStatementLine,
} from '~domain/reconciliation/statement'
import { statusDueEvent } from '~domain/transfers/events'
import type { AuthAdapter } from '~server/auth/adapter'
import { setRoles } from '~server/authz/roles'
import { withTx, type Tx } from '~server/db/client'
import {
  externalStatementLines,
  externalStatements,
  orderFills,
  orders,
  reconBreaks,
  reconMatches,
  reconSources,
  transfers,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import type { OutboxEvent } from '~server/outbox/handlers'
import { railsProvider } from '~server/providers/rails'
import { statementsProvider } from '~server/providers/statements'
import { onStatusDue } from '~server/transfers/handlers'
import {
  initiatedJournal,
  lockJournal,
  lockTransfer,
  returnTransfer,
  settleTransfer,
  unparkTransfer,
  type Transfer,
} from '~server/transfers/moves'
import { createTestCustomer, fundTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { postJournals as post } from '~test/setup/test-ledger'

import {
  bankMovements,
  breakOr404,
  breakView,
  dayFacts,
  reconciliationSweeper,
  resolveBreakRequest,
} from './index'
import { lineUnmatched } from './match'

// Random weeks at the bank: transfers that settle, come back, park, end
// or take long, share orders whose fills are heard of late, a bank that forgets, repeats, changes and delays their lines,
// and people who end breaks as they like in between. The app has to
// account for every cent on every day of it, name each break for what it
// is, and never leave a person with a break nobody can end. What it
// should say is worked out here from the story, not from its own rules.

const DAY = 24 * 60 * 60 * 1000
const MINUTE = 60 * 1000
/** Days on which something happens, and quiet ones for what is late. */
const DAYS = 10
const at = (day: number, minutes = 0) =>
  new Date(Date.UTC(2026, 2, 2 + day) + minutes * MINUTE)
const NOON = 12 * 60

interface Line {
  after: number
  /** Cents more or less than the transfer. */
  off: bigint
  reference: 'first' | 'second' | 'none'
  echo: boolean
  /** The other way, as a return. */
  back: boolean
}
interface Story {
  kind: 'deposit' | 'withdrawal'
  cents: bigint
  day: number
  /** The bank books it before midnight, and the app hears of it after. */
  overMidnight: boolean
  /**
   * `learned`: the bank's reference and the settlement both reach the
   * app three days later. `returned`: it settles, and the app books
   * its return two days later.
   */
  ledger:
    | 'settled'
    | 'returned'
    | 'by_hand'
    | 'learned'
    | 'parked'
    | 'slow'
    | 'failed'
  lines: Line[]
}
/** The cash of one fill. The bank books it when the order fills. */
interface OrderStory {
  side: 'buy' | 'sell'
  cents: bigint
  day: number
  /** Days until the app hears of the fill. Null when it never does. */
  heard: number | null
  /** Whether the order has ended here without the fill. */
  gone: boolean
  /** Cents each line of the bank is off by. */
  lines: bigint[]
}
interface Week {
  stories: Story[]
  orders: OrderStory[]
  strays: { day: number; cents: bigint; direction: 'in' | 'out' }[]
  /** Deposits from before the bank was connected. */
  history: {
    cents: bigint
    /** The day the bank books it. Null when its opening balance has it. */
    booked: number | null
  }[]
  /** Cents the opening balance is off by. */
  opensOff: bigint
  /** What people do about the open breaks, morning by morning. */
  people: number[]
}

// Not drawn evenly: a line past the grace, a wrong amount and a second
// reference that gives our id back are what a person meets, and rare
const line = fc
  .record<Line>({
    after: fc.constantFrom(0, 0, 1, 4, 5),
    off: fc.constantFrom(0n, 0n, 0n, -1_00n, -60_00n),
    reference: fc.constantFrom('first', 'first', 'second', 'none'),
    echo: fc.boolean(),
    back: fc.constantFrom(false, false, false, true),
  })
  .map((one) => ({ ...one, echo: one.echo || one.reference === 'second' }))
const weeks = fc.record<Week>({
  stories: fc.array(
    fc.record<Story>({
      kind: fc.constantFrom('deposit', 'withdrawal'),
      // Two amounts, so that equal ones and sums of zero are common
      cents: fc.constantFrom(100_00n, 175_00n),
      day: fc.integer({ min: 0, max: 2 }),
      overMidnight: fc.boolean(),
      ledger: fc.constantFrom(
        'settled',
        'settled',
        'returned',
        'by_hand',
        'by_hand',
        'learned',
        'parked',
        'slow',
        'failed'
      ),
      lines: fc.array(line, { maxLength: 3 }),
    }),
    { minLength: 3, maxLength: 6 }
  ),
  orders: fc.array(
    fc.record<OrderStory>({
      side: fc.constantFrom('buy', 'sell'),
      cents: fc.constantFrom(100_00n, 175_00n),
      day: fc.integer({ min: 0, max: 2 }),
      heard: fc.constantFrom(0, 0, 1, 5, null),
      gone: fc.boolean(),
      lines: fc.constantFrom([0n], [0n], [], [0n, 0n], [-1_00n]),
    }),
    { maxLength: 2 }
  ),
  strays: fc.array(
    fc.record({
      day: fc.integer({ min: 0, max: 5 }),
      cents: fc.constantFrom(100_00n, 175_00n),
      direction: fc.constantFrom('in' as const, 'out' as const),
    }),
    { maxLength: 2 }
  ),
  people: fc.array(fc.nat(5), { minLength: 12, maxLength: 12 }),
  history: fc.array(
    fc.record({
      cents: fc.constantFrom(100_00n, 175_00n),
      booked: fc.constantFrom(null, null, 0, 2, 5),
    }),
    { maxLength: 3 }
  ),
  opensOff: fc.constantFrom(0n, 0n, 0n, 40_00n, -100_00n),
})

let t: TestDb | undefined
afterEach(async () => {
  statementsProvider.override(undefined)
  railsProvider.override(undefined)
  setRouteRuntime(undefined)
  await t?.close()
})

const auth = {
  users: { findMany: () => Promise.resolve([]) },
} as unknown as AuthAdapter
const STAFF = { id: 'staff', permissions: [] }

async function live(week: Week) {
  t = await createTestDb({ poolMax: 3 })
  const { db } = t
  let clock = at(0)
  setRouteRuntime({ databaseConfigured: true, db, now: () => clock })
  await withTx(db, (tx) =>
    setRoles(tx, { userId: 'staff', roles: ['ops_admin'], grantedBy: 'test' })
  )
  const customer = await createTestCustomer(t)
  // Dated today, long after the days of the story
  await fundTestCustomer(t, customer.id, 100_000_00n)

  // The bank

  const booked: BankStatementLine[] = week.strays.map((stray, index) => ({
    id: `stray-${index}`,
    direction: stray.direction,
    amount: stray.cents,
    kind: 'other',
    bookedAt: at(stray.day, NOON),
    valueDate: null,
    providerReference: null,
    ourReference: null,
    description: null,
  }))
  const opensWith = week.history.reduce(
    (sum, one) => sum + (one.booked === null ? one.cents : 0n),
    week.opensOff
  )
  const statements: BankStatement[] = []
  statementsProvider.override({
    nextStatement: ({ afterSequence, now }) => {
      const index = afterSequence ?? 0
      if (now < at(index + 1, 10)) return Promise.resolve(null)
      if (!statements[index]) {
        const [start, end] = [at(index), at(index + 1)]
        const lines = booked.filter(
          (one) => one.bookedAt >= start && one.bookedAt < end
        )
        const opening = statements[index - 1]?.closing ?? opensWith
        statements[index] = {
          id: `st-${index}`,
          sequence: index + 1,
          asset: 'USD',
          periodStart: start,
          periodEnd: end,
          opening,
          closing: lines.reduce((sum, one) => sum + signedAmount(one), opening),
          lines,
        }
      }
      return Promise.resolve(statements[index])
    },
  })

  // The app

  /** What the ledger should have at the bank: whose, when and how much. */
  const book: { reference: string; at: Date; signed: bigint }[] = []
  const enter = (transfer: Transfer, back = false) => {
    const into = (transfer.kind === 'deposit') !== back
    book.push({
      reference: transfer.id,
      at: clock,
      signed: into ? transfer.amount : -transfer.amount,
    })
  }
  const settle = async (tx: Tx, transfer: Transfer) => {
    enter(transfer)
    return settleTransfer(tx, transfer, clock)
  }
  const giveBack = async (tx: Tx, transfer: Transfer) => {
    enter(transfer, true)
    await returnTransfer(tx, transfer, { reason: 'RETURNED', now: clock })
  }

  const orderIds = new Map<number, string>()
  const place = async (story: OrderStory, index: number) => {
    const [order] = await db
      .insert(orders)
      .values({
        customerId: customer.id,
        symbol: 'ACME',
        side: story.side,
        type: 'market',
        quantity: 1_000_000n,
        quotePrice: 100_0000n,
        worstPrice: 100_0000n,
        lockedAmount: story.side === 'buy' ? story.cents : 0n,
        state: story.heard === null && story.gone ? 'cancelled' : 'submitted',
        providerRef: `order-${index}`,
      })
      .returning()
    orderIds.set(index, order.id)
    for (const [n, off] of story.lines.entries()) {
      booked.push({
        id: `order-${index}-${n}`,
        direction: story.side === 'buy' ? 'out' : 'in',
        amount: story.cents + off,
        kind: 'broker_settlement',
        bookedAt: clock,
        valueDate: null,
        providerReference: `fill-${index}`,
        ourReference: order.id,
        description: null,
      })
    }
  }
  /** The app hears of the fill, which carries the time it happened. */
  const hear = (story: OrderStory, index: number) =>
    withTx(db, async (tx) => {
      const orderId = orderIds.get(index)!
      const executedAt = at(story.day, NOON)
      const [fill] = await tx
        .insert(orderFills)
        .values({
          orderId,
          quantity: 1_000_000n,
          price: 100_0000n,
          amount: story.cents,
          executedAt,
          providerFillId: `fill-${index}`,
        })
        .returning()
      await tx
        .update(orders)
        .set({ state: 'filled', filledQuantity: 1_000_000n })
        .where(eq(orders.id, orderId))
      const { side, cents: amount } = story
      await post(tx, tradeSettled({ fillId: fill.id, side, amount }))
      book.push({
        reference: fill.id,
        at: executedAt,
        signed: side === 'buy' ? -amount : amount,
      })
    })

  const ids = new Map<number, string>()
  const learn = (index: number) =>
    withTx(db, async (tx) => {
      const [row] = await tx
        .update(transfers)
        .set({ providerReference: `first-${index}` })
        .where(eq(transfers.id, ids.get(index)!))
        .returning()
      await settle(tx, row)
    })

  const begin = async (story: Story, index: number) => {
    const { kind, ledger } = story
    const waits = ledger === 'parked'
    const deposit = kind === 'deposit'
    await withTx(db, async (tx) => {
      const [transfer] = await tx
        .insert(transfers)
        .values({
          customerId: customer.id,
          kind,
          rail: 'bank',
          asset: 'USD',
          amount: story.cents,
          state: waits
            ? 'parked'
            : ledger === 'failed'
              ? 'failed'
              : 'submitted',
          parkedFrom: waits ? 'submitted' : null,
          parkedAt: waits ? clock : null,
          nextAttemptAt:
            ledger === 'slow' || ledger === 'learned' ? at(DAYS) : null,
          fundingSourceId: 'fs_demo_checking',
          providerReference:
            ledger === 'by_hand' || ledger === 'learned'
              ? null
              : `first-${index}`,
          completedAt: ledger === 'failed' ? clock : null,
        })
        .returning()
      ids.set(index, transfer.id)
      if (ledger !== 'failed') {
        await post(
          tx,
          deposit ? initiatedJournal(transfer) : lockJournal(transfer)
        )
      }
      if (['settled', 'returned', 'by_hand'].includes(ledger)) {
        await settle(tx, transfer)
        // The return watch is over: what comes back now is a break
        await tx
          .update(transfers)
          .set({ nextAttemptAt: null })
          .where(eq(transfers.id, transfer.id))
      }
      const out = !deposit
      for (const [n, one] of story.lines.entries()) {
        booked.push({
          id: `line-${index}-${n}`,
          direction: out === one.back ? 'in' : 'out',
          amount: story.cents + one.off,
          kind: one.back ? 'return' : deposit ? 'deposit' : 'payout',
          bookedAt: new Date(
            (story.overMidnight
              ? at(story.day, 24 * 60 - 1)
              : clock
            ).getTime() +
              one.after * DAY
          ),
          valueDate: null,
          providerReference:
            one.reference === 'none' ? null : `${one.reference}-${index}`,
          ourReference: one.echo ? transfer.id : null,
          description: null,
        })
      }
    })
  }

  /** Settled here before the first statement begins. */
  const recall = async ({ cents, booked: day }: Week['history'][number]) => {
    const providerReference = `history-${crypto.randomUUID()}`
    const transfer = await withTx(db, async (tx) => {
      const [row] = await tx
        .insert(transfers)
        .values({
          customerId: customer.id,
          kind: 'deposit',
          rail: 'bank',
          asset: 'USD',
          amount: cents,
          state: 'submitted',
          fundingSourceId: 'fs_demo_checking',
          providerReference,
        })
        .returning()
      await post(tx, initiatedJournal(row))
      await settle(tx, row)
      await tx
        .update(transfers)
        .set({ nextAttemptAt: null })
        .where(eq(transfers.id, row.id))
      return row
    })
    if (day === null) return
    booked.push({
      id: providerReference,
      direction: 'in',
      amount: cents,
      kind: 'deposit',
      bookedAt: at(day, NOON),
      valueDate: null,
      providerReference,
      ourReference: transfer.id,
      description: null,
    })
  }

  // What has to hold at every moment

  const ended = new Map<string, unknown>()
  const check = async () => {
    // What a person or the app ended stays as it was, to the last field
    for (const row of await db.select().from(reconBreaks)) {
      if (ended.has(row.id)) expect(row).toEqual(ended.get(row.id))
      else if (row.state !== 'open') ended.set(row.id, row)
    }
    const list = await db
      .select()
      .from(externalStatements)
      .orderBy(externalStatements.sequence)
    // What the opening balance has too little of: it is off, or a line
    // of a day before is still to come
    const gap = week.history.reduce(
      (sum, one) =>
        sum -
        (one.booked !== null && one.booked >= list.length ? one.cents : 0n),
      week.opensOff
    )
    const m = bankMovements(db)
    for (const { statement, summary } of await dayFacts(db, list, {
      viewerId: 'staff',
      now: clock,
    })) {
      const where = `day ${statement.sequence} at ${clock.toISOString()}`
      expect(summary.proof.unexplained, where).toBe(formatDecimal(gap, 2))
      expect(summary.proof.atOpening, where).toBe(formatDecimal(gap, 2))
      expect(summary.status === 'unexplained', where).toBe(gap !== 0n)
      const inBook = book.filter((one) => one.at < statement.periodEnd)
      expect(summary.proof.ledger, where).toBe(
        formatDecimal(
          inBook.reduce((sum, one) => sum + one.signed, 0n),
          2
        )
      )
      const unmatched =
        (await db.$count(
          externalStatementLines,
          and(
            lineUnmatched(),
            lt(externalStatementLines.bookedAt, statement.periodEnd)
          )
        )) +
        (
          await db
            .select({ id: m.journalId })
            .from(m)
            .where(
              and(
                gte(m.at, at(0)),
                lt(m.at, statement.periodEnd),
                sql`not exists (select 1 from recon_matches where recon_matches.journal_id = ${m.journalId})`
              )
            )
        ).length
      // Clean says that everything has its match, and nothing else does
      expect(summary.status === 'clean', where).toBe(
        unmatched === 0 && gap === 0n
      )
    }
  }

  /** Every open break says what the story says is wrong. */
  const checkTypes = async () => {
    const lines = await db.select().from(externalStatementLines)
    const breaks = await db.select().from(reconBreaks)
    const pairs = await db.select().from(reconMatches)
    const matched = new Set(pairs.map((row) => row.lineId))
    const rows = new Map(
      (await db.select().from(transfers)).map((row) => [row.id, row])
    )
    const fills = new Map(
      (await db.select().from(orderFills)).map((row) => [
        row.providerFillId,
        row.id,
      ])
    )
    const journals = await db.select().from(bankMovements(db))

    /** The movement each line is about, by the story of its id. */
    const groups = new Map<
      string,
      { reference?: string; lines: typeof lines }
    >()
    for (const one of lines) {
      const [what, index, n] = one.providerLineId.split('-')
      let group: string | null = null
      let reference: string | undefined
      if (what === 'order') {
        group = `order-${index}`
        reference = fills.get(`fill-${index}`)
      } else if (what === 'line') {
        const told = week.stories[Number(index)].lines[Number(n)]
        const transfer = rows.get(ids.get(Number(index))!)!
        const known =
          (told.reference === 'first' && transfer.providerReference !== null) ||
          (told.echo &&
            (told.reference === 'none' || transfer.providerReference === null))
        if (known) group = `${transfer.id} ${one.direction}`
        reference = transfer.id
      }
      const open = breaks.find(
        (row) => row.lineId === one.id && row.state === 'open'
      )
      if (group === null) {
        if (!matched.has(one.id)) {
          expect(
            breaks.some((row) => row.lineId === one.id),
            one.providerLineId
          ).toBe(true)
        }
        // Named by no record, but perhaps by another line of the bank
        const again = lines.some(
          (other) =>
            other.id !== one.id &&
            one.providerReference !== null &&
            other.providerReference === one.providerReference &&
            other.kind === one.kind
        )
        if (open && !(again && open.type === 'duplicate_at_bank')) {
          expect(open.type, one.providerLineId).toBe('unknown_at_bank')
        }
        continue
      }
      const entry = groups.get(group) ?? { reference, lines: [] }
      entry.lines.push(one)
      groups.set(group, entry)
    }

    for (const [name, group] of groups) {
      const { direction } = group.lines[0]
      const journal = journals.find(
        (row) =>
          row.reference === group.reference && row.direction === direction
      )
      const open = breaks.filter(
        (row) =>
          row.state === 'open' &&
          group.lines.some((one) => one.id === row.lineId)
      )
      const where = `${name}: ${open.map((row) => row.type).join()}`
      const twice = open.filter((row) => row.type === 'duplicate_at_bank')
      for (const row of open) {
        if (twice.includes(row)) continue
        expect(row.type, where).toBe(
          journal ? 'amount_differs' : 'not_in_ledger'
        )
        if (!journal) continue
        // Both sides in the one break, unless another has the ledger's
        const elsewhere = breaks.some(
          (other) =>
            other.id !== row.id && other.journalId === journal.journalId
        )
        expect(row, where).toMatchObject(
          elsewhere
            ? { journalId: null, ledgerAmount: null }
            : { journalId: journal.journalId, ledgerAmount: journal.signed }
        )
      }
      // A second line is one only next to a first
      expect(twice.length, where).toBeLessThan(group.lines.length)
      expect(
        open.filter((row) => row.type === 'amount_differs').length,
        where
      ).toBeLessThan(2)
      // A line of the right amount is never left over next to a journal
      // that is still free
      const free =
        journal !== undefined &&
        !pairs.some((row) => row.journalId === journal.journalId) &&
        !breaks.some(
          (row) =>
            row.journalId === journal.journalId && row.type === 'amount_differs'
        )
      const left = group.lines.filter(
        (one) => one.amount === journal?.amount && !matched.has(one.id)
      )
      if (free) expect(left, where).toEqual([])
    }
  }

  const run = async () => {
    await db.update(reconSources).set({ nextRunAt: new Date(0) })
    await reconciliationSweeper.run(db, { now: clock, budgetMs: 60_000 })
    await checkTypes()
  }

  const openBreaks = () =>
    db
      .select()
      .from(reconBreaks)
      .where(eq(reconBreaks.state, 'open'))
      .orderBy(reconBreaks.bookedAt, reconBreaks.id)

  const viewOf = (id: string) =>
    withTx(db, async (tx) =>
      breakView(tx, {
        row: await breakOr404(tx, id, STAFF.id),
        auth,
        viewer: { id: STAFF.id, permissions: ['ops:recon:resolve'] },
      })
    )

  /** Ends the break by one of the reasons it offers, if it offers any. */
  const end = async (id: string, choice: number): Promise<boolean> => {
    const view = await viewOf(id)
    const allowed = view.reasons.filter(
      (reason) => view.actions[reason].allowed
    )
    if (view.state !== 'open' || allowed.length === 0) return false
    const reason = allowed[choice % allowed.length]
    await withTx(db, (tx) =>
      resolveBreakRequest(tx, {
        breakId: id,
        reason,
        offsetLineId:
          reason === 'OFFSET_AT_BANK' ? view.offsets[0].id : undefined,
        expectedVersion: view.version,
        viewer: STAFF,
        auth,
        now: clock,
        requestId: 'model',
      })
    )
    return true
  }

  /** Does what the page of a break says, where no reason ends it. */
  const followNextStep = async (id: string) => {
    const view = await viewOf(id)
    const step = view.nextStep!
    expect(view.type, step).toBe('not_in_ledger')
    if (/has booked this movement since/.test(step)) return
    if (view.order) {
      expect(step).toMatch(/end it at the broker from its page/)
      const index = [...orderIds].find(([, one]) => one === view.order!.id)![0]
      await hear(week.orders[index], index)
      return
    }
    await withTx(db, async (tx: Tx) => {
      const row = (await lockTransfer(tx, view.transfer!.id)) as Transfer
      if (/resolve it the way the bank booked it/.test(step)) {
        const actor = { type: 'operator', id: 'staff' } as const
        enter(row)
        await unparkTransfer(tx, row, { to: 'settled', actor, now: clock })
      } else if (/have the bank asked once more/.test(step)) {
        // As the app does it: the bank is asked by the reference, and
        // a transfer that has none gets no answer
        railsProvider.override({
          ...railsProvider.get(),
          getTransfer: (reference) =>
            Promise.resolve({ reference, status: 'returned' }),
        })
        const event = {
          ...statusDueEvent(row.id, 1, row.resumes),
          attempt: 1,
        } as unknown as OutboxEvent
        await onStatusDue(tx, event, { maxAttempts: 1 })
        const after = (await lockTransfer(tx, row.id)) as Transfer
        if (after.state === 'returned') enter(row, true)
      } else {
        // Its page: the bank is still asked, and answers now
        expect(step).toMatch(/its page says what it waits for/)
        if (row.state === 'settled') {
          // Only a return can still come of a settled transfer, and only
          // while the bank is asked about it
          expect(view.line!.kind).toBe('return')
          expect(row.nextAttemptAt).not.toBeNull()
          await giveBack(tx, row)
        } else {
          await settle(tx, row)
        }
      }
    })
  }

  // The days

  for (const [index, one] of week.history.entries()) {
    clock = at(-20 + index * 9)
    await recall(one)
  }
  let choices = 0
  for (let day = 0; day < DAYS; day += 1) {
    clock = at(day, 0.5)
    for (const [index, story] of week.stories.entries()) {
      if (story.overMidnight && story.day + 1 === day) await begin(story, index)
    }
    // After midnight and before the first run of the day
    clock = at(day, 5)
    if (day > 0) await check()
    clock = at(day, 20)
    await run()
    await check()
    for (const { id } of await openBreaks()) {
      const choice = week.people[choices % week.people.length]
      choices += 1
      // Often a person leaves it for another day
      if (choice > 1) await end(id, choice)
    }
    await check()
    clock = at(day, NOON)
    for (const [index, story] of week.stories.entries()) {
      if (story.ledger === 'learned' && story.day + 3 === day) {
        await learn(index)
      }
      const began = story.day + (story.overMidnight ? 1 : 0)
      if (story.ledger === 'returned' && began + 2 === day) {
        await withTx(db, async (tx) =>
          giveBack(tx, (await lockTransfer(tx, ids.get(index)!))!)
        )
      }
      if (!story.overMidnight && story.day === day) await begin(story, index)
    }
    for (const [index, story] of week.orders.entries()) {
      if (story.day === day) await place(story, index)
      if (story.heard !== null && story.day + story.heard === day) {
        await hear(story, index)
      }
    }
    // Something written now can be days old by its record
    await check()
  }

  // Every break that is left can be ended the way its page says
  clock = at(DAYS, 20)
  await run()
  for (let round = 0; (await openBreaks()).length > 0; round += 1) {
    expect(round, 'a break nobody can end').toBeLessThan(8)
    for (const { id } of await openBreaks()) {
      if ((await viewOf(id)).state !== 'open') continue
      if (!(await end(id, round))) await followNextStep(id)
    }
    clock = new Date(clock.getTime() + 5 * DAY)
    await run()
    await check()
  }
  await t.close()
  t = undefined
}

it('accounts for every cent of any week, and leaves no break without an end', async () => {
  await fc.assert(fc.asyncProperty(weeks, live), {
    numRuns: Number(process.env.RECON_MODEL_RUNS ?? 60),
    // The same weeks on every run, so a failure is a change in the code
    seed: Number(process.env.RECON_MODEL_SEED ?? 20260302),
    interruptAfterTimeLimit: 240_000,
  })
}, 300_000)
