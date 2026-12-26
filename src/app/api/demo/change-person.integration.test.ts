import { setTimeout as pause } from 'node:timers/promises'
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

import type { PersonaKey } from '~domain/demo/personas'
import { provisionUser } from '~server/auth/better-auth/provision'
import { withTx } from '~server/db/client'
import { seedPersonas, seedReferenceData } from '~server/db/seed'
import { markDemoDatabase } from '~server/demo/meta'
import { createDemoBetterAuth, setDemoAuth } from '~server/demo/sign-in'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import {
  cookiesOf,
  createTestAuth,
  TEST_AUTH_SECRET,
  TEST_ORIGIN,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { GET as getMe } from '../v1/me/route'
import { POST as signInAsPersona } from './sign-in/route'

// Going on as the next person of the tour, from a page that asks the
// server every two seconds. A request of that page can be under way while
// the person changes, and the answer to it must not sign the new one out.

vi.mock('~server/demo/mode', () => ({ demoMode: () => true }))

/** What the route left for after its answer, as Next.js would run it. */
const afterwards = vi.hoisted(() => [] as (() => Promise<void>)[])
vi.mock('next/server', () => ({
  after: (task: () => Promise<void>) => afterwards.push(task),
}))

type Handler = (request: Request, context: RouteContext) => Promise<Response>

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
  const testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    stepUpEnforcement: 'on',
  })
  setDemoAuth(
    createDemoBetterAuth({
      db: t.db,
      secret: TEST_AUTH_SECRET,
      baseUrl: TEST_ORIGIN,
      signUpEnabled: false,
      rateLimit: false,
      log: false,
    })
  )
  await seedReferenceData(t.db)
  await seedPersonas(t.db, (db, input) =>
    provisionUser(testAuth.auth, db, input)
  )
  await withTx(t.db, (tx) => markDemoDatabase(tx, new Date()))
}, 120_000)

afterAll(async () => {
  setDemoAuth(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

beforeEach(() => {
  afterwards.length = 0
})
afterEach(() => vi.useRealTimers())

const call = (
  handler: Handler,
  method: string,
  cookie: string,
  body?: unknown
) =>
  handler(
    new Request(`${TEST_ORIGIN}/api/test`, {
      method,
      headers: {
        origin: TEST_ORIGIN,
        ...(cookie ? { cookie } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }),
    { params: Promise.resolve({}) }
  )
const signIn = (persona: PersonaKey, cookie = '') =>
  call(signInAsPersona, 'POST', cookie, { persona })
const who = async (cookie: string) => {
  const response = await call(getMe, 'GET', cookie)
  return response.status === 200
    ? ((await response.json()) as { user: { name: string } }).user.name
    : response.status
}

describe('changing person', () => {
  it('answers what the page before has under way, then ends its session', async () => {
    const jordan = cookiesOf(await signIn('jordan'))
    const riley = cookiesOf(await signIn('riley', jordan), jordan)
    expect(await who(riley)).toBe('Riley Chen')

    // Sent with the old cookie, answered after the change
    expect(await who(jordan)).toBe('Jordan Lee')

    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const ending = Promise.all(afterwards.map((task) => task()))
    await vi.advanceTimersByTimeAsync(4_000)
    // Time for a sign-out that did not wait to reach the database
    await pause(300)
    expect(await who(jordan)).toBe('Jordan Lee')
    await vi.advanceTimersByTimeAsync(2_000)
    vi.useRealTimers()
    await ending

    expect(await who(jordan)).toBe(401)
    expect(await who(riley)).toBe('Riley Chen')
  })

  it('has nothing to end for a browser that comes in signed out', async () => {
    const riley = cookiesOf(await signIn('riley'))
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const ending = Promise.all(afterwards.map((task) => task()))
    await vi.advanceTimersByTimeAsync(10_000)
    vi.useRealTimers()
    await ending
    expect(await who(riley)).toBe('Riley Chen')
  })
})
