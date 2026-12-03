import { count, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { withTx } from '~server/db/client'
import { demoMetaTable } from '~server/db/schema'
import { pgError } from '~test/setup/pg-error'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import {
  bumpDemoEpoch,
  demoMeta,
  markDemoDatabase,
  NotDemoDatabaseError,
} from './meta'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

// Each test starts from a database that is not the demo's
beforeEach(async () => {
  await t.db.delete(demoMetaTable)
})

const seededAt = new Date('2026-12-01T04:00:00.000Z')
const later = (hours: number) =>
  new Date(seededAt.getTime() + hours * 60 * 60 * 1000)

const rows = async () =>
  (await t.db.select({ n: count() }).from(demoMetaTable))[0].n

describe('demoMeta', () => {
  it('is null in a database that was migrated and seeded, and not set up as the demo', async () => {
    // The template of every test database ran the migrations and the
    // reference data of `pnpm db:seed`, and neither writes the row
    expect(await demoMeta(t.db)).toBeNull()
  })
})

describe('markDemoDatabase', () => {
  it('makes the database the demo, at epoch 1 and with no reset yet', async () => {
    const meta = await withTx(t.db, (tx) => markDemoDatabase(tx, seededAt))
    expect(meta).toEqual({ epoch: 1, seededAt, resetAt: null })
    expect(await demoMeta(t.db)).toEqual(meta)
  })

  it('keeps the record a database already has', async () => {
    await withTx(t.db, (tx) => markDemoDatabase(tx, seededAt))
    await withTx(t.db, (tx) => bumpDemoEpoch(tx, later(24)))

    const again = await withTx(t.db, (tx) => markDemoDatabase(tx, later(48)))
    expect(again).toEqual({ epoch: 2, seededAt, resetAt: later(24) })
    expect(await rows()).toBe(1)
  })

  it('writes one record when several runs mark the database at once', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        withTx(t.db, (tx) => markDemoDatabase(tx, later(index)))
      )
    )
    expect(await rows()).toBe(1)
    const stored = await demoMeta(t.db)
    for (const result of results) expect(result).toEqual(stored)
  })
})

describe('bumpDemoEpoch', () => {
  it('adds one to the epoch and records when the reset finished', async () => {
    await withTx(t.db, (tx) => markDemoDatabase(tx, seededAt))

    expect(await withTx(t.db, (tx) => bumpDemoEpoch(tx, later(24)))).toEqual({
      epoch: 2,
      seededAt,
      resetAt: later(24),
    })
    expect(await withTx(t.db, (tx) => bumpDemoEpoch(tx, later(48)))).toEqual({
      epoch: 3,
      seededAt,
      resetAt: later(48),
    })
    expect(await demoMeta(t.db)).toEqual({
      epoch: 3,
      seededAt,
      resetAt: later(48),
    })
  })

  it('refuses a database that is not the demo, and writes nothing', async () => {
    await expect(
      withTx(t.db, (tx) => bumpDemoEpoch(tx, later(24)))
    ).rejects.toThrow(NotDemoDatabaseError)
    expect(await demoMeta(t.db)).toBeNull()
    expect(await rows()).toBe(0)
  })

  it('is undone with the transaction it ran in', async () => {
    await withTx(t.db, (tx) => markDemoDatabase(tx, seededAt))
    await expect(
      withTx(t.db, async (tx) => {
        await bumpDemoEpoch(tx, later(24))
        throw new Error('the reset failed after the bump')
      })
    ).rejects.toThrow('the reset failed')
    expect(await demoMeta(t.db)).toEqual({ epoch: 1, seededAt, resetAt: null })
  })
})

describe('the demo_meta table', () => {
  it('holds one row at most', async () => {
    await withTx(t.db, (tx) => markDemoDatabase(tx, seededAt))

    // The same key again
    expect(
      await pgError(
        t.db.insert(demoMetaTable).values({ epoch: 1, seededAt: later(1) })
      )
    ).toMatchObject({ code: '23505', constraint: 'demo_meta_pkey' })
    // Any other key
    expect(
      await pgError(
        t.db
          .insert(demoMetaTable)
          .values({ singleton: false, epoch: 1, seededAt: later(1) })
      )
    ).toMatchObject({ code: '23514', constraint: 'demo_meta_singleton_check' })
    expect(await rows()).toBe(1)
  })

  it('refuses an epoch below 1', async () => {
    await withTx(t.db, (tx) => markDemoDatabase(tx, seededAt))
    expect(
      await pgError(
        t.db
          .update(demoMetaTable)
          .set({ epoch: sql`${demoMetaTable.epoch} - 1` })
      )
    ).toMatchObject({ code: '23514', constraint: 'demo_meta_epoch_check' })
  })
})
