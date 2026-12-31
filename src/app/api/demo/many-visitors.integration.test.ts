import { desc, like } from 'drizzle-orm'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { DEMO_FLOATS } from '~domain/demo/top-up'
import {
  VISITOR_CAP_WINDOW_SECONDS,
  VISITORS_PER_DAY,
} from '~domain/demo/visitors'
import { provisionUser } from '~server/auth/better-auth/provision'
import { createDb, createPool } from '~server/db/client'
import { authUser, rateLimitBuckets } from '~server/db/schema'
import {
  createDemoBetterAuth,
  demoAuth,
  setDemoAuth,
} from '~server/demo/sign-in'
import { visitorCapKeys } from '~server/demo/visitor'
import { contracts } from '~server/http/contracts'
import { contractOf } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import type { Route } from '~test/support/route-caller'
import { availableOf, jordanOfTheDemo, spendAll } from '~test/support/spend-all'
import {
  cookiesOf,
  createTestAuth,
  TEST_AUTH_SECRET,
  TEST_ORIGIN,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { POST as resetDemo } from '../cron/demo-reset/route'
import { GET as getDemoAuthenticator } from './authenticator/route'
import { POST as startAuthenticatorSetup } from './authenticator/setup/route'
import { POST as signInAsPersona } from './sign-in/route'
import { GET as getDemoTour } from './tour/route'
import { POST as continueAsDemoVisitor } from './visitors/continue/route'
import { POST as startDemoVisitor } from './visitors/route'

// A link to the demo can bring many people in the same minute, and the demo
// starts fresh every night, whoever is there. An instance of the app has a
// few connections to the database. A request that holds one and asks for
// another takes two: a few of them at once take all there are, and each then
// waits for the others.

vi.mock('~server/demo/mode', () => ({ demoMode: () => true }))

// The world's people are written with the test's own identity provider
const auth = vi.hoisted(() => ({
  provision: undefined as
    undefined | import('~server/auth/adapter').UserProvisioner,
}))
vi.mock('~server/auth', async (original) => ({
  ...(await original<typeof import('~server/auth')>()),
  getUserProvisioner: () => auth.provision,
}))

// What comes in between a new customer who is there and what is done for them
const between = vi.hoisted(() => ({ run: async () => {} }))
vi.mock('~server/demo/visitor', async (original) => {
  const actual = await original<typeof import('~server/demo/visitor')>()
  const whileThere: typeof actual.whileThere = (db, id, work) =>
    actual.whileThere(db, id, async () => {
      await between.run()
      return work()
    })
  return { ...actual, whileThere }
})

const CRON_SECRET = 'test-only-cron-secret-0001'

let t: TestDb
let stop: (() => Promise<void>) | undefined

/** Starts the app again, with a pool of this many connections. */
async function startApp(connections: number) {
  await stop?.()
  const pool = createPool(t.url, { max: connections })
  const db = createDb(pool)
  setRouteRuntime({
    databaseConfigured: true,
    db,
    auth: createTestAuth({ ...t, db }).adapter,
    stepUpEnforcement: 'on',
    cronSecret: CRON_SECRET,
  })
  setDemoAuth(
    createDemoBetterAuth({
      db,
      secret: TEST_AUTH_SECRET,
      baseUrl: TEST_ORIGIN,
      signUpEnabled: false,
      rateLimit: false,
      log: false,
    })
  )
  stop = () => pool.end()
  return pool
}

let addresses = 0

/** Somebody new, at an address of their own, in a browser with its cookies. */
function newVisitor() {
  addresses += 1
  const from = `2001:db8:0:${addresses.toString(16)}::1`
  let cookie = ''
  return async (route: Route, body?: unknown) => {
    const { method, path } = contractOf(route)!
    const response = await route(
      new Request(`${TEST_ORIGIN}${path}`, {
        method,
        headers: {
          origin: TEST_ORIGIN,
          'x-forwarded-for': from,
          ...(cookie ? { cookie } : {}),
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
      { params: Promise.resolve({}) }
    )
    cookie = cookiesOf(response, cookie)
    answers.add(`${contractOf(route)!.operationId} ${response.status}`)
    return response.status
  }
}

/** What every route answered in this test, each answer once. */
const answers = new Set<string>()

const jordan = { persona: 'jordan' }

/** The new customer who was started last, as the way back names them. */
async function lastStarted() {
  const [{ id }] = await t.db
    .select({ id: authUser.id })
    .from(authUser)
    .where(like(authUser.id, 'visitor_%'))
    .orderBy(desc(authUser.createdAt))
    .limit(1)
  return { visitor: id }
}

/** Another visitor has spent the ACUSD, so the next sign-in adds some. */
const spendAllOfJordan = async () =>
  spendAll(t, await jordanOfTheDemo(t), 'ACUSD')
const acusdOfJordan = async () =>
  availableOf(t, await jordanOfTheDemo(t), 'ACUSD')

/** The nightly reset, as the scheduler calls it. */
async function reset() {
  const response = await resetDemo(
    new Request(`${TEST_ORIGIN}/api/cron/demo-reset?force=true`, {
      method: 'POST',
      headers: { authorization: `Bearer ${CRON_SECRET}` },
    }),
    { params: Promise.resolve({}) }
  )
  expect(response.status, await response.clone().text()).toBe(200)
}

const times = <T>(count: number, make: () => T) =>
  Array.from({ length: count }, make)

beforeAll(async () => {
  t = await createTestDb()
  const testAuth = createTestAuth(t)
  auth.provision = (db, input) => provisionUser(testAuth.auth, db, input)
  await startApp(5)
  await reset()
}, 120_000)

afterEach(async () => {
  vi.restoreAllMocks()
  between.run = async () => {}
  answers.clear()
  // Each test may start as many new customers as a day takes
  await t.db.delete(rateLimitBuckets)
})

afterAll(async () => {
  setDemoAuth(undefined)
  setRouteRuntime(undefined)
  await stop?.()
  await t.close()
})

describe('one connection for each visitor', () => {
  // With a single connection, a request that asks for a second one while it
  // holds the first waits for itself
  it('is all that any route of the demo takes', async () => {
    await startApp(1)
    await spendAllOfJordan()
    const visitor = newVisitor()
    const asJordan = newVisitor()
    const told = {
      startDemoVisitor: await visitor(startDemoVisitor),
      startDemoAuthenticatorSetup: await visitor(startAuthenticatorSetup),
      continueAsDemoVisitor: await visitor(
        continueAsDemoVisitor,
        await lastStarted()
      ),
      signInAsPersona: await asJordan(signInAsPersona, jordan),
      getDemoAuthenticator: await asJordan(getDemoAuthenticator),
      getDemoTour: await asJordan(getDemoTour),
    }
    expect(told).toEqual({
      startDemoVisitor: 201,
      startDemoAuthenticatorSetup: 200,
      continueAsDemoVisitor: 200,
      signInAsPersona: 200,
      getDemoAuthenticator: 200,
      getDemoTour: 200,
    })
    expect(Object.keys(told).sort()).toEqual(
      contracts
        .filter(({ path }) => path.startsWith('/api/demo/'))
        .map(({ operationId }) => operationId)
        .sort()
    )
    // A top-up that fails keeps nobody out, so it is asked here
    expect(await acusdOfJordan()).toBe(DEMO_FLOATS.jordan!.ACUSD!.to)
  })
})

describe('many visitors in the same moment', () => {
  it('all come in: as a demo person, as a new customer, and with an app of their own', async () => {
    await startApp(5)
    await spendAllOfJordan()
    const customers = times(12, newVisitor)
    const came = await Promise.all([
      ...times(20, () => newVisitor()(signInAsPersona, jordan)),
      ...customers.map((visitor) => visitor(startDemoVisitor)),
    ])
    expect(came).toEqual([...times(20, () => 200), ...times(12, () => 201)])
    expect(await acusdOfJordan()).toBe(DEMO_FLOATS.jordan!.ACUSD!.to)

    const setUp = await Promise.all(
      customers.map((visitor) => visitor(startAuthenticatorSetup))
    )
    expect(setUp).toEqual(times(12, () => 200))
  })
})

describe('a password that is hashed', () => {
  // It is most of the work of a new customer. With a connection each, five of
  // them would keep everybody else out for as long as it takes
  it('takes no connection meanwhile', async () => {
    const pool = await startApp(5)
    const { password } = await demoAuth().$context
    const taken: number[] = []
    for (const name of ['hash', 'verify'] as const) {
      const work = password[name] as (...args: unknown[]) => unknown
      vi.spyOn(password, name).mockImplementation(((...args: unknown[]) => {
        taken.push(pool.totalCount - pool.idleCount)
        return work(...args)
      }) as never)
    }
    const visitor = newVisitor()
    expect(await visitor(startDemoVisitor)).toBe(201)
    expect(await visitor(startAuthenticatorSetup)).toBe(200)
    // Made, signed in, and asked for again to set up an authenticator
    expect(taken).toEqual([0, 0, 0])
  })

  it('is hashed for nobody whom a cap of the day keeps out', async () => {
    const day = VISITOR_CAP_WINDOW_SECONDS * 1000
    const windowStart = new Date(Math.floor(Date.now() / day) * day)
    await t.db.insert(rateLimitBuckets).values({
      key: visitorCapKeys.all,
      windowStart,
      count: VISITORS_PER_DAY,
      expiresAt: new Date(windowStart.getTime() + day),
    })
    const { password } = await demoAuth().$context
    const hash = vi.spyOn(password, 'hash')
    expect(await newVisitor()(startDemoVisitor)).toBe(429)
    expect(hash).not.toHaveBeenCalled()
  })
})

describe('the nightly reset', () => {
  it('runs while people come in without a pause', async () => {
    await startApp(5)
    let over = false
    let visits = 0
    const people = times(8, async () => {
      while (!over) {
        const visitor = newVisitor()
        await visitor(signInAsPersona, jordan)
        await visitor(startDemoVisitor)
        if ((await visitor(startAuthenticatorSetup)) === 200) visits += 1
      }
    })
    try {
      for (let night = 0; night < 4; night += 1) {
        // Somebody is always in the middle of something when it comes
        const before = visits
        await vi.waitFor(() => expect(visits).toBeGreaterThan(before + 8), {
          timeout: 20_000,
        })
        await reset()
      }
    } finally {
      over = true
      await Promise.all(people)
    }
    // Let in, signed out by the reset, or asked to try again in a minute
    expect(
      [...answers].filter((one) => !/ (200|201|401|503)$/.test(one))
    ).toEqual([])
  }, 120_000)

  it('asks a new customer it took away in the same moment to try again', async () => {
    const refused = (status: number) => expect(status).toBe(503)
    between.run = reset
    refused(await newVisitor()(startDemoVisitor))

    between.run = async () => {}
    const visitor = newVisitor()
    await visitor(startDemoVisitor)
    between.run = reset
    refused(await visitor(startAuthenticatorSetup))

    between.run = async () => {}
    const back = newVisitor()
    await back(startDemoVisitor)
    const customer = await lastStarted()
    between.run = reset
    refused(await back(continueAsDemoVisitor, customer))
  }, 120_000)
})
