import { and, eq } from 'drizzle-orm'
import fc from 'fast-check'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { readCustomerSearch } from '~domain/customers/search'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { nameStartsWith } from './name-search'
import { authUser } from './schema'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
})
afterAll(async () => {
  await t?.close()
})

/** Whether what somebody typed finds a person of this name. */
async function finds(name: string, typed: string): Promise<boolean> {
  const search = readCustomerSearch(typed)
  if (search?.by !== 'name') throw new Error(`"${typed}" is no name`)
  const id = crypto.randomUUID()
  await t.db.insert(authUser).values({ id, name, email: `${id}@example.org` })
  const rows = await t.db
    .select({ id: authUser.id })
    .from(authUser)
    .where(
      and(eq(authUser.id, id), nameStartsWith(authUser.name, search.words))
    )
  return rows.length === 1
}

describe('finding somebody by name', () => {
  it.each([
    'Example Bakery B.V.',
    'J.P. Miller',
    'Novo Freight A/S',
    'Tulip.com Ltd',
    "Siobhan O'Brien",
    'Anne-Marie Dupont',
    'Smith & Sons, Inc.',
    'Zoë Ångström',
    'Miller <and> Sons',
  ])('takes %j as it is written', async (name) => {
    expect(await finds(name, name)).toBe(true)
  })

  it('takes the start of each part, in any order and any case', async () => {
    expect(await finds('Example Bakery B.V.', 'v exa')).toBe(true)
    expect(await finds('Anne-Marie Dupont', 'MAR dup')).toBe(true)
    expect(await finds('Anne-Marie Dupont', 'arie')).toBe(false)
  })

  it('takes any name as it is written, whatever signs are in it', async () => {
    const sign = fc.constantFrom(...` .,;:/\\-_+*@~%=?#!&'"()[]<>|$`)
    const word = fc.stringMatching(/^[a-zA-Zéüñ0-9]{1,7}$/)
    const name = fc
      .array(fc.tuple(word, sign), { minLength: 1, maxLength: 6 })
      .map((parts) => parts.flat().join(''))
      .filter((text) => readCustomerSearch(text)?.by === 'name')
    await fc.assert(
      fc.asyncProperty(name, async (written) => {
        expect(await finds(written, written), written).toBe(true)
      }),
      { numRuns: 1_000 }
    )
  })
})
