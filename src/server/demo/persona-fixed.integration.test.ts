import { and, eq, isNull } from 'drizzle-orm'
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

import { DEMO_LIMIT_CODES } from '~domain/demo/limits'
import { PERSONAS } from '~domain/demo/personas'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import type { Problem } from '~lib/api/problem'
import { setRoles } from '~server/authz/roles'
import { withTx } from '~server/db/client'
import {
  demoMetaTable,
  userRoles,
  withdrawalDestinations,
} from '~server/db/schema'
import { STRANGER_WALLET } from '~server/demo/world/cast'
import { CODE_FOR_SIGN_IN_ONLY } from '~server/auth/better-auth/served-endpoints'
import { setRouteRuntime } from '~server/http/runtime'
import { addDestination } from '~server/transfers'
import {
  callAuth,
  createTestAuth,
  createTestUser,
  signIn,
  type TestAuth,
} from '~test/setup/test-auth'
import { createTestCustomer } from '~test/setup/test-customer'
import { createTestDb, type TestDb } from '~test/setup/test-db'
import { OWN_WALLET } from '~test/setup/test-transfer'
import { createMemoryAuth, type MemoryAuth } from '~test/support/memory-auth'

import { POST as assignRolesRoute } from '../../app/api/ops/v1/users/[userId]/roles/route'
import { DELETE as removeDestinationRoute } from '../../app/api/v1/destinations/[destinationId]/route'

// What a demo person is cannot be changed by a visitor in demo mode:
// their sign-in, and the addresses the demo world gave them. Their
// roles and other sessions are in limits.routes.test.ts.

const demo = vi.hoisted(() => ({ on: true }))
vi.mock('~server/demo/mode', () => ({ demoMode: () => demo.on }))

const jordan = PERSONAS.find((persona) => persona.key === 'jordan')!
const sam = PERSONAS.find((persona) => persona.key === 'sam')!

let t: TestDb
let testAuth: TestAuth

beforeAll(async () => {
  t = await createTestDb()
  testAuth = createTestAuth(t)
})

afterAll(() => t.close())

beforeEach(() => {
  demo.on = true
})

const problemOf = async (response: Response) =>
  (await response.json()) as Problem & { message?: string }

describe("a persona's sign-in", () => {
  const password = 'test-only-sign-in-pass'
  const jordanSecret = 'test-only-jordan-authenticator'

  beforeAll(async () => {
    await createTestUser(testAuth, t, {
      id: sam.id,
      email: 'sam.check@example.org',
      password,
    })
    await createTestUser(testAuth, t, {
      id: jordan.id,
      email: 'jordan.check@example.org',
      password,
      totpSecret: jordanSecret,
    })
  })

  /**
   * Signs Sam in over HTTP. In demo mode the password form is not
   * served (persona-sign-in.integration.test.ts), so the session is made
   * with demo mode off, and used with it on.
   */
  const samSignedIn = async () => {
    demo.on = false
    try {
      return await signIn(testAuth, {
        email: 'sam.check@example.org',
        password,
      })
    } finally {
      demo.on = true
    }
  }

  it('does not start enrolment for a persona over HTTP', async () => {
    const cookie = await samSignedIn()
    const response = await callAuth(testAuth, '/two-factor/enable', {
      cookie,
      body: { password },
    })
    expect(response.status).toBe(404)
  })

  // The route of the app that does confirm one refuses a persona too
  // (src/app/api/demo/demo.integration.test.ts)
  it('confirms no enrolment through the endpoint of the sign-in form', async () => {
    const cookie = await samSignedIn()
    const response = await callAuth(testAuth, '/two-factor/verify-totp', {
      cookie,
      body: { code: '123456' },
    })
    expect(response.status).toBe(403)
    const body = await problemOf(response)
    expect(body.code).toBe(CODE_FOR_SIGN_IN_ONLY)
  })

  it('serves no way to turn the second factor off or change a password', async () => {
    const cookie = await samSignedIn()
    for (const path of ['/two-factor/disable', '/change-password']) {
      const response = await callAuth(testAuth, path, {
        cookie,
        body: {
          password,
          currentPassword: password,
          newPassword: 'x'.repeat(20),
        },
      })
      expect(response.status, path).toBe(404)
    }
  })

  it('lets a persona set one up with demo mode off', async () => {
    const cookie = await samSignedIn()
    demo.on = false
    const response = await callAuth(testAuth, '/two-factor/enable', {
      cookie,
      body: { password },
    })
    expect(response.status).toBe(200)
  })
})

describe('the addresses the demo world gives a persona', () => {
  let memory: MemoryAuth
  let customerId: string
  // The demo world was built at this moment
  const worldTime = new Date(Date.UTC(2026, 11, 1, 4, 0, 0))
  const later = new Date(Date.UTC(2026, 11, 1, 9, 0, 0))
  let watchedWallet: string

  beforeAll(async () => {
    customerId = (await createTestCustomer(t, { userId: jordan.id })).id
    const seeded = await withTx(t.db, (tx) =>
      addDestination(tx, {
        customerId,
        label: 'Watched wallet',
        address: '0xbad0000000000000000000000000000000000001',
        details: OWN_WALLET,
        actor: { type: 'system' },
        now: worldTime,
        coolOffHours: 0,
      })
    )
    watchedWallet = seeded.id
    // The demo database's record, as a reset writes it once the world
    // is in place
    await t.db
      .insert(demoMetaTable)
      .values({ seededAt: new Date(worldTime.getTime() + 1000) })
  })

  beforeEach(() => {
    memory = createMemoryAuth()
    memory.addUser({ id: jordan.id })
    setRouteRuntime({
      databaseConfigured: true,
      db: t.db,
      auth: memory.adapter,
      stepUpEnforcement: 'on',
      now: () => later,
    })
  })

  afterEach(() => setRouteRuntime(undefined))

  const remove = (destinationId: string) => {
    const { headers } = memory.signIn(jordan.id)
    headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
    return removeDestinationRoute(
      new Request(
        `http://localhost:3000/api/v1/destinations/${destinationId}`,
        {
          method: 'DELETE',
          headers,
        }
      ),
      { params: Promise.resolve({ destinationId }) }
    )
  }

  const onTheList = async (id: string) =>
    (
      await t.db
        .select()
        .from(withdrawalDestinations)
        .where(
          and(
            eq(withdrawalDestinations.id, id),
            isNull(withdrawalDestinations.removedAt)
          )
        )
    ).length === 1

  it('cannot be removed in the demo: the tour needs them', async () => {
    const response = await remove(watchedWallet)
    expect(response.status).toBe(403)
    const problem = await problemOf(response)
    expect(problem.code).toBe(DEMO_LIMIT_CODES.person_fixed)
    expect(problem.detail).toMatch(/came with the demo/)
    expect(await onTheList(watchedWallet)).toBe(true)
  })

  it('nor can the one a stranger left in an account: it tells the story', async () => {
    const left = await withTx(t.db, (tx) =>
      addDestination(tx, {
        customerId,
        ...STRANGER_WALLET,
        details: OWN_WALLET,
        actor: { type: 'system' },
        now: worldTime,
        coolOffHours: 0,
      })
    )
    expect((await remove(left.id)).status).toBe(403)
    expect(await onTheList(left.id)).toBe(true)
  })

  it('leaves an address a visitor added right after a reset free to remove', async () => {
    const added = await withTx(t.db, (tx) =>
      addDestination(tx, {
        customerId,
        label: 'Savings wallet',
        address: '0x600d0000000000000000000000000000000000c2',
        details: OWN_WALLET,
        actor: { type: 'user', id: jordan.id },
        // A second after the world was built
        now: new Date(worldTime.getTime() + 1000),
        coolOffHours: 0,
      })
    )
    const response = await remove(added.id)
    expect(response.status).toBe(200)
    expect(await onTheList(added.id)).toBe(false)
  })

  it('leaves an address a visitor added free to remove', async () => {
    const added = await withTx(t.db, (tx) =>
      addDestination(tx, {
        customerId,
        label: 'My wallet',
        address: '0x600d0000000000000000000000000000000000c1',
        details: OWN_WALLET,
        actor: { type: 'user', id: jordan.id },
        now: later,
        coolOffHours: 0,
      })
    )
    const response = await remove(added.id)
    expect(response.status).toBe(200)
    expect(await onTheList(added.id)).toBe(false)
  })

  it('can be removed with demo mode off', async () => {
    demo.on = false
    const response = await remove(watchedWallet)
    expect(response.status).toBe(200)
    expect(await onTheList(watchedWallet)).toBe(false)
  })
})

describe('roles in the demo', () => {
  let memory: MemoryAuth
  let admin: string
  const noor = 'world_noor_haddad'
  const visitor = 'visitor_0000000000000001'

  beforeAll(async () => {
    memory = createMemoryAuth()
    admin = memory.addUser().id
    // The route looks the user up before it changes their roles
    memory.addUser({ id: noor })
    memory.addUser({ id: visitor })
    await withTx(t.db, async (tx) => {
      await setRoles(tx, {
        userId: admin,
        roles: ['ops_admin'],
        grantedBy: 'test',
      })
      for (const userId of [noor, visitor]) {
        await setRoles(tx, { userId, roles: ['customer'], grantedBy: 'test' })
      }
    })
  })

  beforeEach(() => {
    setRouteRuntime({
      databaseConfigured: true,
      db: t.db,
      auth: memory.adapter,
      // The code is not what is tested here
      stepUpEnforcement: 'off',
      now: () => new Date(),
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    setRouteRuntime(undefined)
    vi.mocked(console.warn).mockRestore()
  })

  const assign = (userId: string, roles: string[]) => {
    const { headers } = memory.signIn(admin)
    headers.set(IDEMPOTENCY_KEY_HEADER, crypto.randomUUID())
    headers.set('content-type', 'application/json')
    return assignRolesRoute(
      new Request(`http://localhost:3000/api/ops/v1/users/${userId}/roles`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ roles }),
      }),
      { params: Promise.resolve({ userId }) }
    )
  }

  const rolesOf = async (userId: string) =>
    (
      await t.db
        .select({ role: userRoles.role })
        .from(userRoles)
        .where(eq(userRoles.userId, userId))
    )
      .map((row) => row.role)
      .sort()

  it('refuses any change to a made-up customer of the world, and keeps their roles', async () => {
    for (const roles of [['customer', 'ops_reviewer'], []]) {
      const response = await assign(noor, roles)
      expect(response.status).toBe(403)
      const problem = await problemOf(response)
      expect(problem.code).toBe(DEMO_LIMIT_CODES.person_fixed)
      expect(problem.detail).toMatch(/customers of the demo world/)
    }
    expect(await rolesOf(noor)).toEqual(['customer'])
  })

  it('refuses taking the customer role from anyone', async () => {
    const response = await assign(visitor, ['ops_admin'])
    expect(response.status).toBe(403)
    expect((await problemOf(response)).detail).toMatch(
      /keeps the customer role/
    )
    expect(await rolesOf(visitor)).toEqual(['customer'])
  })

  it('lets a staff role be added to a visitor, and taken away again', async () => {
    // One that acts is asked for, and waits for a second person
    expect((await assign(visitor, ['customer', 'ops_reviewer'])).status).toBe(
      202
    )
    expect(await rolesOf(visitor)).toEqual(['customer'])
    expect((await assign(visitor, ['customer', 'auditor'])).status).toBe(200)
    expect(await rolesOf(visitor)).toEqual(['auditor', 'customer'])
    expect((await assign(visitor, ['customer'])).status).toBe(200)
    expect(await rolesOf(visitor)).toEqual(['customer'])
  })

  it('is as before with demo mode off', async () => {
    demo.on = false
    expect((await assign(noor, ['ops_reviewer'])).status).toBe(200)
    expect(await rolesOf(noor)).toEqual(['ops_reviewer'])
    expect((await assign(noor, ['customer'])).status).toBe(200)
  })
})
