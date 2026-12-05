import { betterAuth } from 'better-auth'
import { memoryAdapter } from 'better-auth/adapters/memory'
import { describe, expect, it } from 'vitest'

import { isDemoMadeId } from '~server/demo/strangers'

// The demo knows the people it made by the namespaces of their ids
// (src/server/demo/strangers.ts). An id Better Auth makes for anyone
// else must never fall in one, or the demo would take that person for
// its own.

/**
 * Ids as Better Auth makes them, by its own generator: the app leaves
 * the library's default in place.
 */
async function betterAuthIds(count: number): Promise<string[]> {
  const auth = betterAuth({
    secret: 'a test secret that is long enough for the library',
    baseURL: 'http://localhost:3000',
    database: memoryAdapter({}),
    logger: { disabled: true },
  })
  const context = await auth.$context
  return Array.from({ length: count }, () =>
    String(context.generateId({ model: 'user' }))
  )
}

describe('an id Better Auth makes', () => {
  it('is never one the demo takes for its own', async () => {
    const ids = await betterAuthIds(2_000)
    // Its ids, 32 letters and digits, and none the same
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) {
      expect(id).toMatch(/^[A-Za-z0-9]{32}$/)
      expect(isDemoMadeId(id), id).toBe(false)
    }
  })
})
