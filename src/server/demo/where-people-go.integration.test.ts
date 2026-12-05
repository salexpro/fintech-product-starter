import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { withTx } from '~server/db/client'
import { customers, demoMetaTable, userRoles } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { demoDatabaseRefusal } from './where-people-go'

// In demo mode `pnpm persona:fund` writes only to the demo's own
// database, one marked as the demo's that holds nobody the demo did not
// make.

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

describe('demoDatabaseRefusal', () => {
  it('refuses a database that is not marked as the demo', async () => {
    expect(await withTx(t.db, (tx) => demoDatabaseRefusal(tx))).toMatch(
      /^In demo mode this runs only on the demo's database/
    )
  })

  it("lets the demo's database through, with its own people in it", async () => {
    await t.db
      .insert(demoMetaTable)
      .values({ seededAt: new Date('2026-12-01T04:00:00Z') })
    await t.db.insert(userRoles).values([
      { userId: 'persona_jordan_lee', role: 'customer' },
      { userId: 'world_noor_haddad', role: 'customer' },
      { userId: 'visitor_0000000000000001', role: 'customer' },
    ])
    expect(await withTx(t.db, (tx) => demoDatabaseRefusal(tx))).toBeNull()
  })

  it('refuses a marked database that holds someone the demo did not make', async () => {
    await t.db.insert(customers).values({ userId: 'product_user_1' })
    try {
      expect(await withTx(t.db, (tx) => demoDatabaseRefusal(tx))).toMatch(
        /^This database holds people the demo did not make, in customers/
      )
    } finally {
      await t.db.delete(customers).where(eq(customers.userId, 'product_user_1'))
    }
  })
})
