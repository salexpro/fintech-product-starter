import { sql } from 'drizzle-orm'
import { integer, pgTable } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ASSET_CODES } from '~domain/money/assets'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { withTx } from './client'
import { assets, instruments } from './schema'
import { minorUnits } from './schema/columns'
import { seedReferenceData } from './seed'

// A table only this file knows, to exercise the amount column type
const probe = pgTable('amount_probe', {
  id: integer('id').primaryKey(),
  amount: minorUnits('amount').notNull(),
})

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
  await t.db.execute(
    sql`CREATE TABLE amount_probe (id integer PRIMARY KEY, amount numeric(38,0) NOT NULL)`
  )
})

afterAll(() => t.close())

describe('test database', () => {
  it('runs on Postgres 17', async () => {
    const { rows } = await t.db.execute<{ version: string }>(
      sql`SELECT current_setting('server_version') AS version`
    )
    expect(rows[0].version).toMatch(/^17\./)
  })

  it('starts migrated and seeded, from the template', async () => {
    const rows = await t.db.select().from(assets)
    expect(rows.map((row) => row.code).sort()).toEqual([...ASSET_CODES].sort())
    expect(await t.db.select().from(instruments)).toHaveLength(3)
  })

  it('belongs to this file alone', async () => {
    const other = await createTestDb()
    try {
      expect(other.name).not.toBe(t.name)
      await t.db.insert(probe).values({ id: 100, amount: 1n })
      // The other clone has no such table, let alone the row
      await expect(
        other.db.execute(sql`SELECT 1 FROM amount_probe`)
      ).rejects.toThrow()
    } finally {
      await other.close()
    }
  })
})

describe('seedReferenceData', () => {
  it('can run again without duplicates or errors', async () => {
    await seedReferenceData(t.db)
    await seedReferenceData(t.db)
    expect(await t.db.select().from(assets)).toHaveLength(ASSET_CODES.length)
  })
})

describe('amount columns', () => {
  it('store and return bigint without losing a digit', async () => {
    const widest = 10n ** 38n - 1n
    await t.db.insert(probe).values([
      { id: 1, amount: widest },
      { id: 2, amount: -widest },
      { id: 3, amount: 0n },
    ])
    const rows = await t.db.select().from(probe).orderBy(probe.id)
    expect(rows.slice(0, 3).map((row) => row.amount)).toEqual([
      widest,
      -widest,
      0n,
    ])
    expect(typeof rows[0].amount).toBe('bigint')
  })

  it('refuse a value wider than 38 digits', async () => {
    await expect(
      t.db.insert(probe).values({ id: 4, amount: 10n ** 38n })
    ).rejects.toThrow()
  })
})

describe('withTx', () => {
  it('commits when the work resolves', async () => {
    await withTx(t.db, (tx) => tx.insert(probe).values({ id: 10, amount: 5n }))
    const rows = await t.db
      .select()
      .from(probe)
      .where(sql`${probe.id} = 10`)
    expect(rows).toHaveLength(1)
  })

  it('rolls everything back when the work throws', async () => {
    await expect(
      withTx(t.db, async (tx) => {
        await tx.insert(probe).values({ id: 11, amount: 5n })
        throw new Error('stop')
      })
    ).rejects.toThrow('stop')
    const rows = await t.db
      .select()
      .from(probe)
      .where(sql`${probe.id} = 11`)
    expect(rows).toHaveLength(0)
  })
})
