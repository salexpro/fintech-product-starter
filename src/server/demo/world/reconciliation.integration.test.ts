import { asc, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import type { UserProvisioner } from '~server/auth/adapter'
import { withTx, type Tx } from '~server/db/client'
import {
  externalStatementLines,
  externalStatements,
  ledgerJournals,
  reconBreaks,
  reconMatches,
  transfers,
} from '~server/db/schema'
import { withRouteRuntime } from '~server/http/runtime'
import { dayFacts } from '~server/reconciliation/ops-read'
import { reconciliationSweeper } from '~server/reconciliation/sweeper'
import { provisionUser } from '~server/auth/better-auth/provision'
import { createTestAuth } from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { seedDemoWorld } from './index'

// What the demo world leaves in reconciliation, whatever the hour it is
// built at. The build checks itself (checkWorld), so a world that does
// not come out as planned throws. Each one is built in a transaction
// that is rolled back.

vi.mock('~server/demo/mode', () => ({ demoMode: () => true }))

let t: TestDb
let provision: UserProvisioner

beforeAll(async () => {
  t = await createTestDb()
  const { auth } = createTestAuth(t)
  provision = (db, input) => provisionUser(auth, db, input)
})
afterAll(() => t.close())

class Undo extends Error {}

/** Builds the world as of `now`, looks at it, and takes it back. */
async function world(now: Date, look: (tx: Tx) => Promise<void>) {
  await withTx(t.db, async (tx) => {
    await seedDemoWorld(tx, { now, provision })
    await look(tx)
    throw new Undo()
  }).catch((error: unknown) => {
    if (!(error instanceof Undo)) throw error
  })
}

const daysOf = async (tx: Tx, now: Date) =>
  (
    await dayFacts(
      tx,
      await tx
        .select()
        .from(externalStatements)
        .orderBy(asc(externalStatements.sequence)),
      { viewerId: 'nobody', now }
    )
  ).map((day) => day.summary)

describe('the demo world, against its bank', () => {
  // The reset's own hour, noon, and both sides of midnight UTC, of the
  // moment the statement comes out and of the rounds of the last half hour
  it.each([
    '04:00:00',
    '12:00:00',
    '23:59:59',
    '00:00:00',
    '00:00:40',
    '00:02:00',
    '00:05:30',
    '00:09:59',
    '00:10:00',
    '00:12:30',
    '00:15:00',
    '00:20:00',
    '00:24:00',
    '00:33:00',
    '01:01:30',
    '02:03:00',
    // And of the hours the days before it are set to
    '15:12:00',
    '16:38:00',
    '17:05:00',
    '18:24:00',
  ])('builds at any hour, midnight included: %s', async (time) => {
    const now = new Date(`2026-12-03T${time}.000Z`)
    await world(now, async (tx) => {
      const days = await daysOf(tx, now)
      expect(days[0].status).toBe('clean')
      expect(days.filter((day) => day.status === 'open')).not.toHaveLength(0)
      for (const day of days) expect(day.proof.unexplained).toBe('0.00')
      expect(days.at(-1)!.proof).toMatchObject({ openBreaks: '74.00' })
    })
  })

  it('has three months of days that agree to the cent, and then a day with the two breaks', async () => {
    const now = new Date('2026-12-03T04:00:00.000Z')
    await world(now, async (tx) => {
      const days = await daysOf(tx, now)
      // The first day of all has one deposit
      expect(days[0].proof).toEqual({
        bank: '1200.00',
        ledger: '1200.00',
        difference: '0.00',
        inFlight: '0.00',
        openBreaks: '0.00',
        accepted: '0.00',
        unexplained: '0.00',
        atOpening: '0.00',
      })
      expect(days.length).toBeGreaterThan(93)
      const breaks = days.findIndex((day) => day.status === 'open')
      for (const day of days.slice(0, breaks)) {
        expect(day.status, day.periodStart).toBe('clean')
        expect(day.proof.difference).toBe('0.00')
      }
      expect(
        days.slice(breaks - 1).map((day) => [day.status, day.openBreaks])
      ).toEqual([
        ['clean', 0],
        ['open', 2],
        // Nothing of their own, and the breaks are still in their sums
        ['carried', 0],
        ['carried', 0],
      ])
      // The day before the breaks has the two deposits of the first stretch
      const [before, last] = days.slice(breaks - 2, breaks)
      expect(Number(last.proof.bank) - Number(before.proof.bank)).toBe(1300)
    })
  })

  it("shows Priya Nair's late return as a true third break the day after, and explains the rest", async () => {
    const now = new Date('2026-12-03T04:00:00.000Z')
    await world(now, async (tx) => {
      const journals = await tx.$count(ledgerJournals)
      const morning = new Date('2026-12-04T00:20:00.000Z')
      const db = tx as unknown as TestDb['db']
      await withRouteRuntime(
        { now: () => morning, db, mockProviderDb: db },
        () => reconciliationSweeper.run(db, { now: morning, budgetMs: 60_000 })
      )
      const breaks = await tx
        .select({ type: reconBreaks.type, state: transfers.state })
        .from(reconBreaks)
        .leftJoin(transfers, eq(transfers.id, reconBreaks.transferId))
        .orderBy(asc(reconBreaks.type))
      expect(breaks).toEqual([
        { type: 'amount_differs', state: 'settled' },
        { type: 'not_in_ledger', state: 'parked' },
        { type: 'unknown_at_bank', state: null },
      ])
      // The bank and the broker booked a full day, and all of it matched
      const open = await tx
        .select({ kind: externalStatementLines.kind })
        .from(externalStatementLines)
        .leftJoin(
          reconMatches,
          eq(reconMatches.lineId, externalStatementLines.id)
        )
        .where(isNull(reconMatches.lineId))
      expect(open).toHaveLength(3)
      const kinds = await tx
        .selectDistinct({ kind: externalStatementLines.kind })
        .from(externalStatementLines)
      expect(kinds.map((row) => row.kind).sort()).toEqual([
        'broker_settlement',
        'deposit',
        'other',
        'payout',
        'return',
      ])
      expect(await tx.$count(ledgerJournals)).toBe(journals)
    })
  })
})
