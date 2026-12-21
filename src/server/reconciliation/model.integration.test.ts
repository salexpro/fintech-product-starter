import { and, eq, lt, sql } from 'drizzle-orm'
import fc from 'fast-check'
import { afterEach, expect, it } from 'vitest'

import {
  signedAmount,
  type BankStatement,
  type BankStatementLine,
} from '~domain/reconciliation/statement'
import type { AuthAdapter } from '~server/auth/adapter'
import { setRoles } from '~server/authz/roles'
import { withTx, type Tx } from '~server/db/client'
import {
  externalStatementLines,
  externalStatements,
  reconBreaks,
  reconSources,
  transfers,
} from '~server/db/schema'
import { setRouteRuntime } from '~server/http/runtime'
import { post } from '~server/ledger'
import { statementsProvider } from '~server/providers/statements'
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

import {
  bankMovements,
  breakOr404,
  breakView,
  dayFacts,
  reconciliationSweeper,
  resolveBreakRequest,
} from './index'
import { lineUnmatched } from './match'

// Random weeks at the bank: transfers that settle, park, end or take
// long, a bank that forgets, repeats, changes and delays their lines,
// and people who end breaks as they like in between. The app has to
// account for every cent on every day of it, and never leave a person
// with a break nobody can end.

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
   * app three days later.
   */
  ledger: 'settled' | 'by_hand' | 'learned' | 'parked' | 'slow' | 'failed'
  lines: Line[]
}
interface Week {
  stories: Story[]
  strays: { day: number; cents: bigint; direction: 'in' | 'out' }[]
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
  strays: fc.array(
    fc.record({
      day: fc.integer({ min: 0, max: 5 }),
      cents: fc.constantFrom(100_00n, 175_00n),
      direction: fc.constantFrom('in' as const, 'out' as const),
    }),
    { maxLength: 2 }
  ),
  people: fc.array(fc.nat(5), { minLength: 12, maxLength: 12 }),
})

let t: TestDb | undefined
afterEach(async () => {
  statementsProvider.override(undefined)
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
        const opening = statements[index - 1]?.closing ?? 0n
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

  const ids = new Map<number, string>()
  const learn = (index: number) =>
    withTx(db, async (tx) => {
      const [row] = await tx
        .update(transfers)
        .set({ providerReference: `first-${index}` })
        .where(eq(transfers.id, ids.get(index)!))
        .returning()
      await settleTransfer(tx, row, clock)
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
      if (ledger === 'settled' || ledger === 'by_hand') {
        await settleTransfer(tx, transfer, clock)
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
    const m = bankMovements(db)
    for (const { statement, summary } of await dayFacts(db, list, {
      viewerId: 'staff',
      now: clock,
    })) {
      const where = `day ${statement.sequence} at ${clock.toISOString()}`
      expect(summary.proof.unexplained, where).toBe('0.00')
      expect(summary.status, where).not.toBe('unexplained')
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
                lt(m.at, statement.periodEnd),
                sql`not exists (select 1 from recon_matches where recon_matches.journal_id = ${m.journalId})`
              )
            )
        ).length
      // Clean says that everything has its match, and nothing else does
      expect(summary.status === 'clean', where).toBe(unmatched === 0)
    }
  }

  const run = async () => {
    await db.update(reconSources).set({ nextRunAt: new Date(0) })
    await reconciliationSweeper.run(db, { now: clock, budgetMs: 60_000 })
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
    await withTx(db, async (tx: Tx) => {
      const row = (await lockTransfer(tx, view.transfer!.id)) as Transfer
      if (/resolve it the way the bank booked it/.test(step)) {
        const actor = { type: 'operator', id: 'staff' } as const
        await unparkTransfer(tx, row, { to: 'settled', actor, now: clock })
      } else if (/have the bank asked once more/.test(step)) {
        await returnTransfer(tx, row, { reason: 'RETURNED', now: clock })
      } else {
        // Its page: the bank is still asked, and answers now
        expect(step).toMatch(/its page says what it waits for/)
        if (row.state === 'settled') {
          // Only a return can still come of a settled transfer, and only
          // while the bank is asked about it
          expect(view.line!.kind).toBe('return')
          expect(row.nextAttemptAt).not.toBeNull()
          await returnTransfer(tx, row, { reason: 'RETURNED', now: clock })
        } else {
          await settleTransfer(tx, row, clock)
        }
      }
    })
  }

  // The days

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
      if (!story.overMidnight && story.day === day) await begin(story, index)
    }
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
