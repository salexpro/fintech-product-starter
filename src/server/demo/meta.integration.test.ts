import { count, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { provisionUser } from '~server/auth/better-auth/provision'
import { withTx } from '~server/db/client'
import {
  authUser,
  customers,
  demoMetaTable,
  userRoles,
} from '~server/db/schema'
import { seedPersonas } from '~server/db/seed'
import { pgError } from '~test/setup/pg-error'
import { createTestAuth } from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import {
  bumpDemoEpoch,
  demoMeta,
  markDemoDatabase,
  NotDemoDatabaseError,
  OtherPeopleInDatabaseError,
  othersInDatabase,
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
    // A clone of the template, untouched by this file: the template ran
    // the migrations and the reference data of `pnpm db:seed`, and
    // neither may write the row
    const untouched = await createTestDb()
    try {
      expect(await demoMeta(untouched.db)).toBeNull()
      expect(
        (await untouched.db.select({ n: count() }).from(demoMetaTable))[0].n
      ).toBe(0)
    } finally {
      await untouched.close()
    }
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

describe('only a database with nobody but the personas becomes the demo', () => {
  // Each test gets a database of its own, cloned from the migrated and
  // seeded template, which holds no people at all
  const fresh: TestDb[] = []
  const freshDb = async () => {
    const db = await createTestDb()
    fresh.push(db)
    return db
  }
  afterAll(() => Promise.all(fresh.map((db) => db.close())))

  /** What markDemoDatabase throws, or a failure when it does not. */
  const markRefusal = async (db: TestDb) => {
    try {
      await withTx(db.db, (tx) => markDemoDatabase(tx, seededAt))
    } catch (error) {
      return error
    }
    throw new Error('markDemoDatabase marked a database that holds others')
  }

  const seedThePersonas = async (db: TestDb) => {
    const testAuth = createTestAuth(db)
    await seedPersonas(db.db, (tx, input) =>
      provisionUser(testAuth.auth, tx, input)
    )
  }

  it('marks a database that holds the personas and nobody else', async () => {
    const db = await freshDb()
    await seedThePersonas(db)
    expect(await othersInDatabase(db.db)).toEqual([])
    expect(await withTx(db.db, (tx) => markDemoDatabase(tx, seededAt))).toEqual(
      { epoch: 1, seededAt, resetAt: null }
    )
  })

  it('refuses a customer whose user lives outside this database, as with a hosted identity provider', async () => {
    const db = await freshDb()
    await seedThePersonas(db)
    // No auth_user row: customers.user_id has no foreign key on purpose
    await db.db.insert(customers).values({ userId: 'user_hosted_customer' })

    expect(await othersInDatabase(db.db)).toEqual(['customers'])
    const refusal = await markRefusal(db)
    expect(refusal).toBeInstanceOf(OtherPeopleInDatabaseError)
    expect((refusal as OtherPeopleInDatabaseError).tables).toEqual([
      'customers',
    ])
    expect((refusal as Error).message).toMatch(
      /^This database holds people who are not demo personas, in customers\./
    )
    expect(await demoMeta(db.db)).toBeNull()
  })

  it('refuses a role held by someone who is not a persona, with no other row about them', async () => {
    const db = await freshDb()
    await db.db
      .insert(userRoles)
      .values({ userId: 'user_hosted_staff', role: 'ops_admin' })

    expect(await othersInDatabase(db.db)).toEqual(['user_roles'])
    const refusal = await markRefusal(db)
    expect(refusal).toBeInstanceOf(OtherPeopleInDatabaseError)
    expect((refusal as OtherPeopleInDatabaseError).tables).toEqual([
      'user_roles',
    ])
    expect(await demoMeta(db.db)).toBeNull()
  })

  it('refuses a user who is not a persona, and names every table that holds others', async () => {
    const db = await freshDb()
    await db.db.insert(authUser).values({
      id: 'user_someone',
      name: 'Someone Else',
      email: 'someone.else@example.org',
    })
    await db.db.insert(customers).values({ userId: 'user_someone' })
    await db.db
      .insert(userRoles)
      .values({ userId: 'user_someone', role: 'customer' })

    expect(await othersInDatabase(db.db)).toEqual([
      'auth_user',
      'customers',
      'user_roles',
    ])
    const refusal = await markRefusal(db)
    expect((refusal as OtherPeopleInDatabaseError).tables).toEqual([
      'auth_user',
      'customers',
      'user_roles',
    ])
    expect(await demoMeta(db.db)).toBeNull()
  })

  it('refuses when called outside a transaction too', async () => {
    const db = await freshDb()
    await db.db.insert(customers).values({ userId: 'user_hosted_customer' })
    await expect(markDemoDatabase(db.db, seededAt)).rejects.toBeInstanceOf(
      OtherPeopleInDatabaseError
    )
    expect(await demoMeta(db.db)).toBeNull()
  })

  it('leaves a database it has marked alone, whoever came after', async () => {
    const db = await freshDb()
    const first = await withTx(db.db, (tx) => markDemoDatabase(tx, seededAt))
    // The demo world adds customers who are not personas after the mark
    await db.db.insert(customers).values({ userId: 'user_world_customer' })
    await db.db
      .insert(userRoles)
      .values({ userId: 'user_world_customer', role: 'customer' })

    expect(
      await withTx(db.db, (tx) => markDemoDatabase(tx, later(24)))
    ).toEqual(first)
  })

  it('keeps anyone from being added between its check and its mark', async () => {
    const db = await freshDb()
    await withTx(db.db, async (tx) => {
      await markDemoDatabase(tx, seededAt)
      // While the mark's transaction is open, a write to any of the
      // three tables waits for it
      for (const insert of [
        (other: typeof tx) =>
          other.insert(customers).values({ userId: 'user_late' }),
        (other: typeof tx) =>
          other
            .insert(userRoles)
            .values({ userId: 'user_late', role: 'auditor' }),
        (other: typeof tx) =>
          other.insert(authUser).values({
            id: 'user_late',
            name: 'Late Comer',
            email: 'late.comer@example.org',
          }),
      ]) {
        expect(
          await pgError(
            withTx(db.db, async (other) => {
              await other.execute(sql`SET LOCAL lock_timeout = '200ms'`)
              await insert(other)
            })
          )
        ).toMatchObject({ code: '55P03' })
      }
    })
    expect(await othersInDatabase(db.db)).toEqual([])
    expect(await demoMeta(db.db)).not.toBeNull()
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
