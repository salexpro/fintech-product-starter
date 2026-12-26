import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { transfers } from '~server/db/schema'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import {
  batches,
  DAY,
  dice,
  files,
  oneFile,
  settledEvery,
  SimulatedFlow,
  START,
  steady,
} from '~test/support/flow-simulation'

import { readFlow } from './flows'

// What the rule promises was counted in the simulation, over years of
// payments (src/domain/alerts/quiet.simulation.test.ts). So the database has
// to count the same.

let t: TestDb
let customerId: string
beforeAll(async () => {
  t = await createTestDb()
  customerId = (await createTestCustomer(t)).id
})
afterAll(() => t.close())
beforeEach(() => t.db.execute(sql`TRUNCATE transfers CASCADE`))

/** Transfers of a bank that settled at these times. */
const settled = (kind: 'deposit' | 'withdrawal', times: readonly number[]) =>
  t.db.execute(sql`
    INSERT INTO ${transfers}
           (customer_id, kind, rail, asset, amount, state, funding_source_id,
            created_at, completed_at, settled_at)
    SELECT ${customerId}, ${kind}, 'bank', 'USD', 1000, 'settled',
           'fs_demo_checking', at, at, at
      FROM unnest(${sql.param(
        times.map((at) => new Date(at).toISOString())
      )}::timestamptz[]) AS at`)

const DAYS = 14
const LOOKS = 60

describe('a flow read from the database', () => {
  it.each([
    ['one by one', steady(200, DAYS), 0],
    ['by a run every 15 minutes', settledEvery(15, steady(500, DAYS)), 1],
    ['batches at no fixed time', batches(8, DAYS), 1],
    ['a file a day, up to an hour off', files(oneFile, 60, DAYS), 1],
    ['a file every six hours', files(() => [2, 8, 14, 20], 15, DAYS), 1],
  ])('has the same counts as simulated: %s', async (_, came, batchLooks) => {
    // Whole milliseconds, as the app writes them
    const times = came.map(Math.floor)
    await settled('deposit', times)
    // Another flow in the same table, which comes when this one does not
    await settled('withdrawal', steady(90, DAYS).map(Math.floor))
    const flow = new SimulatedFlow(times, DAYS)
    const roll = dice(times.length)
    let withDays = 0
    for (let looks = 0; looks < LOOKS; looks += 1) {
      const look = flow.lookAt(START + roll() * (DAYS - 1) * DAY)
      const simulated = flow.readingAt(look)
      const now = new Date(flow.timeOf(look))
      const read = { now, until: simulated.until }
      expect(await readFlow(t.db, 'bank_deposits', read)).toEqual(simulated)
      withDays += Number(simulated.windows.some(({ days }) => days))
    }
    // The days of batches were read as well, where there are any
    expect(withDays).toBeGreaterThanOrEqual(batchLooks)
  })
})
