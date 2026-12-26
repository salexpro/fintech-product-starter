import { asc, eq, like, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { withTx, type Db } from '~server/db/client'
import { mockProviderRecords, outboxEvents } from '~server/db/schema'
import { getRouteRuntime, setRouteRuntime } from '~server/http/runtime'
import { append } from '~server/outbox/append'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { inWorld, WorldClosedError } from './drive'

// The world's transaction, as the build hands it to the app's code and
// to the mock providers, and what becomes of it once the build is over.

let t: TestDb
const start = new Date('2026-12-03T03:55:00.000Z')

beforeAll(async () => {
  t = await createTestDb()
  setRouteRuntime({ databaseConfigured: true, db: t.db })
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

const record = (reference: string) => ({
  kind: 'rails' as const,
  reference,
  data: {},
})

describe('inWorld', () => {
  it("hands the app's code and the mocks the world's clock and its transaction", async () => {
    await withTx(t.db, (tx) =>
      inWorld(tx, start, async (world) => {
        const runtime = getRouteRuntime()
        expect(runtime.now()).toEqual(start)
        world.clock.advance(1_000)
        expect(runtime.now()).toEqual(new Date(start.getTime() + 1_000))
        expect(runtime.db).toBe(world.db)
        expect(runtime.mockProviderDb).toBe(world.db)
        expect(runtime.immediateDb).toBe(world.db)
        // What the mocks write is part of the world's transaction
        await runtime.mockProviderDb
          .insert(mockProviderRecords)
          .values(record('mock_world_inside'))
      })
    )
    expect(
      await t.db
        .select({ reference: mockProviderRecords.reference })
        .from(mockProviderRecords)
        .where(eq(mockProviderRecords.reference, 'mock_world_inside'))
    ).toEqual([{ reference: 'mock_world_inside' }])
  })

  it("dates a row by the world's clock where the database would by its own, and leaves a time that was given", async () => {
    const given = new Date('2026-12-01T09:00:00.000Z')
    const rows = await withTx(t.db, (tx) =>
      inWorld(tx, start, async (world) => {
        const reference = (name: string) => `mock_world_${name}`
        await world.tx
          .insert(mockProviderRecords)
          .values(record(reference('dated')))
        // In a savepoint of a savepoint, and several at once
        world.clock.advance(60_000)
        await world.db.transaction((outer) =>
          outer.transaction((inner) =>
            inner
              .insert(mockProviderRecords)
              .values([
                record(reference('nested')),
                { ...record(reference('given')), createdAt: given },
              ])
          )
        )
        return world.tx
          .select({
            reference: mockProviderRecords.reference,
            createdAt: mockProviderRecords.createdAt,
            updatedAt: mockProviderRecords.updatedAt,
          })
          .from(mockProviderRecords)
          .where(like(mockProviderRecords.reference, 'mock_world_%ed'))
          .orderBy(asc(mockProviderRecords.reference))
      })
    )
    const later = new Date(start.getTime() + 60_000)
    expect(rows).toEqual([
      { reference: 'mock_world_dated', createdAt: start, updatedAt: start },
      { reference: 'mock_world_nested', createdAt: later, updatedAt: later },
    ])
    const [kept] = await t.db
      .select()
      .from(mockProviderRecords)
      .where(eq(mockProviderRecords.reference, 'mock_world_given'))
    expect(kept).toMatchObject({ createdAt: given, updatedAt: later })
  })

  it("leaves what is due in the outbox to the database's clock, which the world can be ahead of", async () => {
    const ahead = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000)
    const [event] = await withTx(t.db, (tx) =>
      inWorld(tx, ahead, async (world) => {
        await append(world.tx, {
          aggregateType: 'transfer',
          aggregateId: 'transfer-ahead',
          type: 'transfer.created',
          key: 'created',
        })
        return world.tx
          .select({
            createdAt: outboxEvents.createdAt,
            isDue: sql<boolean>`${outboxEvents.nextAttemptAt} <= now()`,
          })
          .from(outboxEvents)
      })
    )
    expect(event).toEqual({ createdAt: ahead, isDue: true })
  })

  it('refuses every query once the build has settled, so a late mock call writes nothing', async () => {
    let leaked: { db: Db; mocks: Db } | undefined
    let late: Promise<unknown> | undefined
    await withTx(t.db, (tx) =>
      inWorld(tx, start, async (world) => {
        leaked = { db: world.db, mocks: getRouteRuntime().mockProviderDb }
        // A mock call that missed its deadline: the build has moved on
        // without it, and it writes after the build is over
        late = new Promise((resolve) => setTimeout(resolve, 50)).then(() =>
          getRouteRuntime()
            .mockProviderDb.insert(mockProviderRecords)
            .values(record('mock_world_late'))
        )
      })
    )

    await expect(late).rejects.toThrow(WorldClosedError)
    expect(() => leaked!.db.select().from(mockProviderRecords)).toThrow(
      'The demo world is built: nothing may use its transaction any more.'
    )
    expect(() => leaked!.mocks.execute('select 1')).toThrow(WorldClosedError)
    expect(
      await t.db
        .select()
        .from(mockProviderRecords)
        .where(eq(mockProviderRecords.reference, 'mock_world_late'))
    ).toEqual([])
  })

  it('closes the transaction to the world when the build fails too', async () => {
    let leaked: Db | undefined
    await expect(
      withTx(t.db, (tx) =>
        inWorld(tx, start, async (world) => {
          leaked = world.db
          throw new Error('The build broke')
        })
      )
    ).rejects.toThrow('The build broke')
    expect(() => leaked!.select().from(mockProviderRecords)).toThrow(
      WorldClosedError
    )
  })

  it('leaves the runtime of the rest of the process as it was', async () => {
    await withTx(t.db, (tx) => inWorld(tx, start, async () => {}))
    expect(getRouteRuntime().db).toBe(t.db)
    expect(getRouteRuntime().now()).not.toEqual(start)
  })
})
