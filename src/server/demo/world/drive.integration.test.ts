import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { withTx, type Db } from '~server/db/client'
import { mockProviderRecords } from '~server/db/schema'
import { getRouteRuntime, setRouteRuntime } from '~server/http/runtime'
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
