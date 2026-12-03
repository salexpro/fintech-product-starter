import { readFile } from 'node:fs/promises'

import { inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { opsListOrderOf } from '~domain/transfers/ops-list'
import { transfers } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { parkedTestDeposit } from '~test/setup/test-transfer'

import { decodeOpsTransferCursor, listOpsTransfers } from './ops-read'

const MIGRATION = new URL(
  '../db/migrations/0048_ops_transfers_parked_at_milliseconds.sql',
  import.meta.url
)

/** Someone on staff with no customer account: no transfer is theirs. */
const VIEWER = 'staff_without_an_account'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

/** Every page of the parked queue, one transfer a page. */
async function parkedQueue() {
  const order = opsListOrderOf('parked')
  const ids: string[] = []
  let cursor: { at: Date; id: string } | null = null
  // A page that repeats its last row would never end: stop well past
  // the three transfers of the test
  while (ids.length < 10) {
    const page = await listOpsTransfers(t.db, {
      filters: { state: 'parked' },
      cursor,
      limit: 1,
      viewerId: VIEWER,
    })
    ids.push(...page.transfers.map((transfer) => transfer.id))
    if (!page.nextCursor) break
    cursor = decodeOpsTransferCursor(page.nextCursor, order)
  }
  return ids
}

describe('parked_at, to the millisecond', () => {
  it('lists a transfer parked before the column existed once, not on two pages', async () => {
    const day = (n: number) => new Date(Date.UTC(2026, 10, n, 9, 30, 0, 250))
    const parked = [
      await parkedTestDeposit(t, { parkedAt: day(1) }),
      await parkedTestDeposit(t, { parkedAt: day(2) }),
      await parkedTestDeposit(t, { parkedAt: day(3) }),
    ]
    const ids = parked.map((transfer) => transfer.id)
    // As the backfill of 0042 left them: the time of the transitions
    // log, which the database writes with microseconds
    await t.db
      .update(transfers)
      .set({
        parkedAt: sql`${transfers.parkedAt} + interval '456 microseconds'`,
      })
      .where(inArray(transfers.id, ids))

    await t.db.execute(sql.raw(await readFile(MIGRATION, 'utf8')))

    expect(await parkedQueue()).toEqual(ids)
    const [{ left }] = await t.db
      .select({ left: sql<number>`count(*)::int` })
      .from(transfers)
      .where(
        sql`${transfers.parkedAt} <> date_trunc('milliseconds', ${transfers.parkedAt})`
      )
    expect(left).toBe(0)
  })
})
