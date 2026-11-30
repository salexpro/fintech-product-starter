import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createTestDb, type TestDb } from '~test/setup/test-db'

import { readSnapshot } from './snapshot'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
  await t.db.execute(
    sql`CREATE TABLE snapshot_probe (id integer PRIMARY KEY, state text NOT NULL)`
  )
})

afterAll(() => t.close())

beforeEach(async () => {
  await t.db.execute(sql`TRUNCATE snapshot_probe`)
  await t.db.execute(
    sql`INSERT INTO snapshot_probe (id, state) VALUES (1, 'submitted')`
  )
})

const stateOf = async (db: Pick<TestDb['db'], 'execute'>) => {
  const { rows } = await db.execute<{ state: string }>(
    sql`SELECT state FROM snapshot_probe WHERE id = 1`
  )
  return rows[0].state
}

describe('readSnapshot', () => {
  it('sees one moment for every query, even when a write commits between two', async () => {
    const seen = await readSnapshot(t.db, async (tx) => {
      const before = await stateOf(tx)
      // Another connection moves the record on and commits, between the
      // read of the row and the read of its moves
      await t.db.execute(
        sql`UPDATE snapshot_probe SET state = 'failed' WHERE id = 1`
      )
      const after = await stateOf(tx)
      return [before, after]
    })
    expect(seen).toEqual(['submitted', 'submitted'])
    // The write did commit; the snapshot only did not see it
    expect(await stateOf(t.db)).toBe('failed')
  })

  it('runs in one transaction, at REPEATABLE READ, read only', async () => {
    const settings = await readSnapshot(t.db, async (tx) => {
      const { rows } = await tx.execute<{
        isolation: string
        readOnly: string
      }>(
        sql`SELECT current_setting('transaction_isolation') AS isolation,
                   current_setting('transaction_read_only') AS "readOnly"`
      )
      return rows[0]
    })
    expect(settings).toEqual({ isolation: 'repeatable read', readOnly: 'on' })
  })

  it('refuses a write', async () => {
    await expect(
      readSnapshot(t.db, (tx) =>
        tx.execute(sql`UPDATE snapshot_probe SET state = 'x' WHERE id = 1`)
      )
    ).rejects.toThrow()
    expect(await stateOf(t.db)).toBe('submitted')
  })

  it('hands back what the read returns', async () => {
    expect(await readSnapshot(t.db, async () => 42)).toBe(42)
  })
})
