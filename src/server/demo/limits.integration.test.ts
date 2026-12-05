import { like } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { z } from 'zod'

import {
  DEMO_BUDGET_COPY,
  DEMO_DAILY_WRITE_BUDGET,
  DEMO_LIMIT_CODES,
  DEMO_WRITE_BUDGET,
} from '~domain/demo/limits'
import type { Problem } from '~lib/api/problem'
import { rateLimitBuckets } from '~server/db/schema'
import { defineContract } from '~server/http/contract'
import { defineRoute, type RouteContext } from '~server/http/define-route'
import { windowStart } from '~server/http/rate-limit'
import { setRouteRuntime } from '~server/http/runtime'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

// The demo's write budget, through defineRoute and a real database:
// what it counts, against which bucket, and for how long.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

let t: TestDb
let memory: MemoryAuth
let clock: Date

beforeAll(async () => {
  t = await createTestDb()
})

afterAll(() => t.close())

beforeEach(async () => {
  demo.on = true
  memory = createMemoryAuth()
  // The start of a window, so a test never runs across two of them
  clock = new Date(Date.UTC(2026, 5, 1, 10, 0, 0))
  await t.db.delete(rateLimitBuckets)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: memory.adapter,
    stepUpEnforcement: 'on',
    now: () => clock,
  })
})

afterEach(() => setRouteRuntime(undefined))

const settings = {
  tag: 'Test',
  permission: null,
  stepUp: null,
  idempotent: false,
  resource: null,
  // Far above the budgets, so only the demo's count can refuse
  rateLimit: { limit: 10_000, windowSeconds: 60 },
  responses: {
    200: { description: 'Done.', body: z.object({ ok: z.boolean() }) },
  },
} as const

const write = defineRoute(
  defineContract({
    ...settings,
    operationId: 'testDemoWrite',
    method: 'POST',
    path: '/api/test/demo-write',
    summary: 'A write',
    auth: 'session',
    request: { body: z.object({ note: z.string() }) },
  })
)(async () => ({ status: 200, body: { ok: true } }))

const read = defineRoute(
  defineContract({
    ...settings,
    operationId: 'testDemoRead',
    method: 'GET',
    path: '/api/test/demo-write',
    summary: 'A read',
    auth: 'session',
    request: {},
  })
)(async () => ({ status: 200, body: { ok: true } }))

const publicWrite = defineRoute(
  defineContract({
    ...settings,
    operationId: 'testDemoPublicWrite',
    method: 'POST',
    path: '/api/test/demo-public-write',
    summary: 'A write anyone can make',
    auth: 'public',
    rateLimit: null,
    request: {},
  })
)(async () => ({ status: 200, body: { ok: true } }))

// A write with a tight limit of its own
const tight = defineRoute(
  defineContract({
    ...settings,
    operationId: 'testDemoTight',
    method: 'POST',
    path: '/api/test/demo-tight',
    summary: 'A write with a tight limit',
    auth: 'session',
    rateLimit: { limit: 3, windowSeconds: 60 },
    request: { body: z.object({ note: z.string() }) },
  })
)(async () => ({ status: 200, body: { ok: true } }))

const noParams: RouteContext = { params: Promise.resolve({}) }

function signedIn() {
  const user = memory.addUser()
  return { user, headers: memory.signIn(user.id).headers }
}

async function send(
  route: typeof write | typeof read | typeof publicWrite | typeof tight,
  options: { headers?: Headers; address?: string | null; method?: string }
) {
  const headers = new Headers(options.headers)
  if (options.address) headers.set('x-forwarded-for', options.address)
  const method = options.method ?? 'POST'
  if (method !== 'GET') headers.set('content-type', 'application/json')
  const response = await route(
    new Request('http://localhost:3000/api/test/demo-write', {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify({ note: 'x' }),
    }),
    noParams
  )
  const problem =
    response.status >= 400 ? ((await response.json()) as Problem) : null
  return {
    status: response.status,
    code: problem?.code ?? null,
    problem,
    response,
  }
}

const demoBuckets = async () =>
  (
    await t.db
      .select()
      .from(rateLimitBuckets)
      .where(like(rateLimitBuckets.key, 'demo:%'))
  ).sort((a, b) => a.key.localeCompare(b.key))

describe('the write budget per address', () => {
  const { limit, windowSeconds } = DEMO_WRITE_BUDGET.perAddress

  it('takes the budget of writes from one address, whoever signs in, and refuses the next', async () => {
    for (let i = 0; i < limit; i += 1) {
      // A new person each time: only the address is the same
      const { headers } = signedIn()
      expect(
        (await send(write, { headers, address: '203.0.113.7' })).status
      ).toBe(200)
    }
    const { headers } = signedIn()
    const refused = await send(write, { headers, address: '203.0.113.7' })
    expect(refused.status).toBe(429)
    expect(refused.code).toBe(DEMO_LIMIT_CODES.address_rate_limited)
    expect(refused.response.headers.get('retry-after')).toBe(
      String(windowSeconds)
    )

    // Another address has a budget of its own
    expect(
      (await send(write, { headers, address: '203.0.113.8' })).status
    ).toBe(200)
  })

  it('counts an IPv6 block as one address', async () => {
    for (let i = 0; i < limit; i += 1) {
      const { headers } = signedIn()
      await send(write, { headers, address: `2001:db8:1:2::${i.toString(16)}` })
    }
    const { headers } = signedIn()
    expect(
      (await send(write, { headers, address: '2001:db8:1:2:ffff::1' })).code
    ).toBe(DEMO_LIMIT_CODES.address_rate_limited)
  })

  it('puts every request without an address in one shared bucket', async () => {
    for (let i = 0; i < limit; i += 1) {
      await send(publicWrite, { address: null })
    }
    expect((await send(publicWrite, { address: null })).code).toBe(
      DEMO_LIMIT_CODES.address_rate_limited
    )
    expect((await demoBuckets()).map((bucket) => bucket.key)).toEqual([
      'demo:address-day:unknown',
      'demo:address:unknown',
    ])
  })

  it('starts again when the window ends', async () => {
    for (let i = 0; i <= limit; i += 1) {
      await send(publicWrite, { address: '198.51.100.1' })
    }
    expect((await send(publicWrite, { address: '198.51.100.1' })).status).toBe(
      429
    )
    clock = new Date(clock.getTime() + (windowSeconds - 1) * 1000)
    expect((await send(publicWrite, { address: '198.51.100.1' })).status).toBe(
      429
    )
    clock = new Date(clock.getTime() + 1000)
    expect((await send(publicWrite, { address: '198.51.100.1' })).status).toBe(
      200
    )
  })
})

describe('the write budget per visitor', () => {
  const { limit } = DEMO_WRITE_BUDGET.perSession

  it('is per session: two visitors as the same persona have budgets of their own', async () => {
    // One address each, and there are 256 in the block used below
    expect(limit).toBeLessThan(200)
    const persona = memory.addUser()
    const first = memory.signIn(persona.id).headers
    const second = memory.signIn(persona.id).headers
    for (let i = 0; i < limit; i += 1) {
      // A new address each time: only the session is the same
      const sent = await send(write, {
        headers: first,
        address: `192.0.2.${i}`,
      })
      expect(sent.status, `write ${i + 1}`).toBe(200)
    }
    const refused = await send(write, {
      headers: first,
      address: '203.0.113.200',
    })
    expect(refused.status).toBe(429)
    expect(refused.code).toBe(DEMO_LIMIT_CODES.session_rate_limited)

    // The other visitor, signed in as the same persona, is not held back
    expect(
      (await send(write, { headers: second, address: '203.0.113.201' })).status
    ).toBe(200)
  })

  it('keeps a far higher ceiling per persona, across every session, as a backstop', async () => {
    const { limit: ceiling } = DEMO_WRITE_BUDGET.perPerson
    expect(ceiling).toBeGreaterThanOrEqual(limit * 10)
    const persona = memory.addUser()
    // Spent by other sessions already: one short of the ceiling
    await t.db.insert(rateLimitBuckets).values({
      key: `demo:user:${persona.id}`,
      count: ceiling - 1,
      windowStart: clock,
      expiresAt: new Date(clock.getTime() + 600_000),
    })
    const fresh = memory.signIn(persona.id).headers
    expect(
      (await send(write, { headers: fresh, address: '198.51.100.20' })).status
    ).toBe(200)
    const refused = await send(write, {
      headers: fresh,
      address: '198.51.100.21',
    })
    expect(refused.status).toBe(429)
    expect(refused.code).toBe(DEMO_LIMIT_CODES.user_rate_limited)
  })
})

describe("a route's own limit in demo mode", () => {
  it('counts each session apart, so one visitor cannot use up a persona for the others', async () => {
    const persona = memory.addUser()
    const first = memory.signIn(persona.id).headers
    const second = memory.signIn(persona.id).headers
    for (let i = 0; i < 3; i += 1) {
      expect(
        (await send(tight, { headers: first, address: '203.0.113.30' })).status
      ).toBe(200)
    }
    const refused = await send(tight, {
      headers: first,
      address: '203.0.113.30',
    })
    expect(refused.code).toBe('RATE_LIMITED')
    expect(
      (await send(tight, { headers: second, address: '203.0.113.31' })).status
    ).toBe(200)
  })

  it('counts by person, as before, with demo mode off', async () => {
    demo.on = false
    const persona = memory.addUser()
    const first = memory.signIn(persona.id).headers
    const second = memory.signIn(persona.id).headers
    for (let i = 0; i < 3; i += 1) {
      await send(tight, { headers: first, address: '203.0.113.32' })
    }
    expect(
      (await send(tight, { headers: second, address: '203.0.113.33' })).code
    ).toBe('RATE_LIMITED')
  })
})

describe('the write budget per address and day', () => {
  const { limit, windowSeconds } = DEMO_DAILY_WRITE_BUDGET.perAddress

  it('refuses the next write once an address has used its day, with its own code', async () => {
    // As if the address had made its day's writes already, a few at a
    // time, inside every ten-minute budget
    await t.db.insert(rateLimitBuckets).values({
      key: 'demo:address-day:203.0.113.40',
      windowStart: windowStart(clock, windowSeconds),
      count: limit,
      expiresAt: new Date(
        windowStart(clock, windowSeconds).getTime() + windowSeconds * 1000
      ),
    })
    const { headers } = signedIn()
    const refused = await send(write, { headers, address: '203.0.113.40' })
    expect(refused.status).toBe(429)
    expect(refused.code).toBe(DEMO_LIMIT_CODES.address_daily_limited)
    expect(refused.problem?.detail).toBe(DEMO_BUDGET_COPY.addressDay)
    // The day ends at 00:00 UTC, which is what the sentence says
    expect(refused.problem?.detail).toMatch(/Its day ends at 00:00 UTC\.$/)
    const midnight = new Date(clock)
    midnight.setUTCHours(24, 0, 0, 0)
    expect(Number(refused.response.headers.get('retry-after'))).toBe(
      Math.ceil((midnight.getTime() - clock.getTime()) / 1000)
    )
    // Another address has a day of its own
    expect(
      (await send(write, { headers, address: '203.0.113.41' })).status
    ).toBe(200)
  })

  it('is far more than the tour needs, and well under a day of the ten-minute budget', () => {
    expect(limit).toBeGreaterThanOrEqual(DEMO_WRITE_BUDGET.perAddress.limit * 5)
    expect(limit).toBeLessThan(
      (DEMO_WRITE_BUDGET.perAddress.limit * windowSeconds) /
        DEMO_WRITE_BUDGET.perAddress.windowSeconds /
        10
    )
  })
})

describe('what the budget counts', () => {
  it('never counts a read', async () => {
    const { headers } = signedIn()
    const reads = DEMO_WRITE_BUDGET.perAddress.limit * 2
    for (let i = 0; i < reads; i += 1) {
      expect(
        (await send(read, { headers, address: '203.0.113.9', method: 'GET' }))
          .status
      ).toBe(200)
    }
    expect(await demoBuckets()).toEqual([])
  })

  it('counts each write once per address, once per session and once per person', async () => {
    const user = memory.addUser()
    const { headers, session } = memory.signIn(user.id)
    await send(write, { headers, address: '203.0.113.10' })
    await send(write, { headers, address: '203.0.113.10' })
    expect(
      (await demoBuckets()).map((bucket) => [bucket.key, bucket.count])
    ).toEqual([
      ['demo:address-day:203.0.113.10', 2],
      ['demo:address:203.0.113.10', 2],
      [`demo:session:${session.id}`, 2],
      [`demo:user:${user.id}`, 2],
    ])
  })

  it('counts nothing with demo mode off', async () => {
    demo.on = false
    const { headers } = signedIn()
    for (let i = 0; i < DEMO_WRITE_BUDGET.perAddress.limit + 5; i += 1) {
      expect(
        (await send(write, { headers, address: '203.0.113.11' })).status
      ).toBe(200)
    }
    expect(await demoBuckets()).toEqual([])
  })
})
