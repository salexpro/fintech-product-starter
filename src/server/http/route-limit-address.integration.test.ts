import { like } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { rateLimitBuckets } from '~server/db/schema'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { createMemoryAuth } from '~test/support/memory-auth'

import { defineContract } from './contract'
import { defineRoute } from './define-route'
import { setRouteRuntime } from './runtime'

// A public route's own limit counts per address, read the way the demo's
// budgets read it (clientAddressKey): one IPv6 block is one address,
// and a port or brackets do not make another.

const route = defineRoute(
  defineContract({
    operationId: 'testPublicLimited',
    method: 'POST',
    path: '/api/test/public-limited',
    summary: 'A public write with a limit of its own',
    tag: 'Test',
    auth: 'public',
    permission: null,
    stepUp: null,
    idempotent: false,
    resource: null,
    rateLimit: { limit: 2, windowSeconds: 60 },
    request: {},
    responses: {
      200: { description: 'Done.', body: z.object({ ok: z.boolean() }) },
    },
  })
)(async () => ({ status: 200, body: { ok: true } }))

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: createMemoryAuth().adapter,
    stepUpEnforcement: 'on',
    now: () => new Date(Date.UTC(2026, 11, 4, 12, 0, 0)),
  })
})

afterAll(async () => {
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(async () => {
  await t.db.delete(rateLimitBuckets)
})

const send = async (address: string) =>
  (
    await route(
      new Request('http://localhost:3000/api/test/public-limited', {
        method: 'POST',
        headers: { 'x-forwarded-for': address },
      }),
      { params: Promise.resolve({}) }
    )
  ).status

const keys = async () =>
  (
    await t.db
      .select({ key: rateLimitBuckets.key })
      .from(rateLimitBuckets)
      .where(like(rateLimitBuckets.key, 'testPublicLimited:%'))
  ).map((row) => row.key)

describe("a public route's own limit per address", () => {
  it('counts one IPv6 block as one address', async () => {
    expect(await send('2001:db8:1:2::1')).toBe(200)
    expect(await send('2001:db8:1:2::2')).toBe(200)
    expect(await send('2001:db8:1:2:ffff::9')).toBe(429)
    expect(await send('2001:db8:1:3::1')).toBe(200)
    expect((await keys()).sort()).toEqual([
      'testPublicLimited:ip:2001:db8:1:2::/64',
      'testPublicLimited:ip:2001:db8:1:3::/64',
    ])
  })

  it('takes a port, brackets and an IPv4 address written as IPv6 off', async () => {
    expect(await send('203.0.113.7:4711')).toBe(200)
    expect(await send('::ffff:203.0.113.7')).toBe(200)
    expect(await send('203.0.113.7')).toBe(429)
    expect(await keys()).toEqual(['testPublicLimited:ip:203.0.113.7'])
  })
})
