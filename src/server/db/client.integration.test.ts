import { sql } from 'drizzle-orm'
import { integer, pgTable } from 'drizzle-orm/pg-core'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ASSET_CODES } from '~domain/money/assets'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { createDb, createPool, withTx, type Tx } from './client'
import { isDatabaseUnavailable } from './errors'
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

describe('a connection that the server closed while nobody used it', () => {
  // As a hosted Postgres does to an app that was frozen for a while. The
  // library kept it when the transaction could not begin, so every such time
  // took one more from the pool (patches/drizzle-orm@0.45.4.patch)
  it('is not kept from the others by the transaction that finds it', async () => {
    const small = await createTestDb({ poolMax: 2 })
    const closer = new Client({ connectionString: small.url })
    await closer.connect()
    try {
      for (let times = 0; times < 4; times += 1) {
        await small.db.execute(sql`SELECT 1`)
        await closer.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid()`
        )
        // Before the pool has heard of it. The first request pays for that
        await withTx(small.db, async () => {}).catch(() => {})
      }
      expect(small.pool.totalCount - small.pool.idleCount).toBe(0)
      expect(await withTx(small.db, async () => 'it works')).toBe('it works')
    } finally {
      await closer.end()
      await small.close()
    }
  })
})

describe('two parts of the app that wait for each other', () => {
  // One has a row and waits, outside the database, for the other, which waits
  // for the row. Postgres cannot see that. Migration 0073 has it end the one
  // that does nothing after a minute. Here it takes a third of a second
  it('do not stand still for ever', async () => {
    const both = await createTestDb({ poolMax: 2 })
    try {
      await both.pool.query(
        `ALTER DATABASE "${both.name}" SET idle_in_transaction_session_timeout = '300ms'`
      )
      const pool = createPool(both.url)
      const db = createDb(pool)
      const usd = sql`SELECT 1 FROM assets WHERE code = 'USD' FOR UPDATE`
      let second: Promise<unknown> | undefined
      const first = withTx(db, async (tx) => {
        await tx.execute(usd)
        second = withTx(db, (other) => other.execute(usd))
        await second
        await tx.execute(sql`SELECT 1`)
      })
      // So its request is told to try again, and not that something broke
      await expect(first).rejects.toSatisfy(isDatabaseUnavailable)
      await expect(second).resolves.toBeDefined()
      // The connection that was ended is not in the pool any more
      expect(await withTx(db, async () => 'it works')).toBe('it works')
      await pool.end()
    } finally {
      await both.close()
    }
  })
})

describe('a transaction that Postgres ends', () => {
  // The app hears of it with a statement, so the error has a code of Postgres
  // and not the words of the driver. It means the same: try again
  it.each([
    [
      'did nothing for too long, in a process that stood still',
      async (tx: Tx) => {
        await tx.execute(
          sql`SET LOCAL idle_in_transaction_session_timeout = '100ms'`
        )
        // Nothing runs meanwhile, as in a function that the platform froze
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400)
        await tx.execute(sql`SELECT 1`)
      },
    ],
    [
      'took too long in all, in the middle of a statement',
      async (tx: Tx) => {
        await tx.execute(sql`SET LOCAL transaction_timeout = '200ms'`)
        await tx.execute(sql`SELECT pg_sleep(2)`)
      },
    ],
  ])('is a database that is away, when it %s', async (_, work) => {
    const small = await createTestDb({ poolMax: 1 })
    try {
      await expect(withTx(small.db, work)).rejects.toSatisfy(
        isDatabaseUnavailable
      )
      expect(await withTx(small.db, async () => 'it works')).toBe('it works')
    } finally {
      await small.close()
    }
  })
})
