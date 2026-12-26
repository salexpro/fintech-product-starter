import { eq, like } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { FREEZABLE_PERSONA_ID } from '~domain/demo/person-fixed'
import type { components } from '~lib/api/schema.gen'
import { IDEMPOTENCY_KEY_HEADER } from '~lib/api/idempotency'
import { provisionUser } from '~server/auth/better-auth/provision'
import { setRoles } from '~server/authz/roles'
import { customerOfUser } from '~server/customers'
import { withTx } from '~server/db/client'
import { seedPersonas } from '~server/db/seed'
import { authUser, customers, demoJourneys } from '~server/db/schema'
import { markDemoDatabase } from '~server/demo/meta'
import { createDemoBetterAuth, setDemoAuth } from '~server/demo/sign-in'
import { worldCustomer } from '~server/demo/world/cast'
import { contracts } from '~server/http/contracts'
import type { RouteContext } from '~server/http/define-route'
import { setRouteRuntime } from '~server/http/runtime'
import {
  cookiesOf,
  createTestAuth,
  TEST_AUTH_SECRET,
  TEST_ORIGIN,
} from '~test/setup/test-auth'
import { createTestDb, type TestDb } from '~test/setup/test-db'

import { POST as signInAsPersona } from './sign-in/route'
import { POST as startDemoVisitor } from './visitors/route'
import { POST as freezeCustomer } from '../ops/v1/customers/[customerId]/freeze/route'
import { GET as getOpsCustomer } from '../ops/v1/customers/[customerId]/route'
import { POST as removeSecondFactor } from '../ops/v1/customers/[customerId]/second-factor/remove/route'
import { GET as getCapabilities } from '../v1/me/capabilities/route'

// What staff do to an account in the demo, where every visitor who picks
// Riley is the same Riley: nobody can take a person away from the other
// visitors. Everybody can try a freeze on Casey Wells, or on a customer of
// their own.

vi.mock('~server/demo/mode', () => ({ demoMode: () => true }))
// Nothing here is written through the framework's cookie store
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: () => undefined,
    getAll: () => [],
    has: () => false,
  }),
}))

type Schemas = components['schemas']
type Handler = (request: Request, context: RouteContext) => Promise<Response>

const handlers: Record<string, Handler> = {
  signInAsPersona,
  startDemoVisitor,
  freezeCustomer,
  removeSecondFactor,
  getOpsCustomer,
  getCapabilities,
}

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
  const testAuth = createTestAuth(t)
  setRouteRuntime({
    databaseConfigured: true,
    db: t.db,
    auth: testAuth.adapter,
    // The code is not what is tested here
    stepUpEnforcement: 'off',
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
  const provision = (
    db: Parameters<typeof provisionUser>[1],
    input: Parameters<typeof provisionUser>[2]
  ) => provisionUser(testAuth.auth, db, input)
  await seedPersonas(t.db, provision)
  await withTx(t.db, async (tx) => {
    await markDemoDatabase(tx, new Date())
    const { id, name, email } = worldCustomer('kofi')
    await provision(tx, { id, name, email, password: 'test-only-test-only' })
    await setRoles(tx, { userId: id, roles: ['customer'], grantedBy: 'test' })
  })
})

afterAll(async () => {
  setDemoAuth(undefined)
  setRouteRuntime(undefined)
  await t.close()
})

/** A browser of a visitor: it keeps the cookies it is given. */
function browser() {
  let cookie = ''
  let address = 0
  const send = async (
    operationId: string,
    { params = {}, body }: { params?: Record<string, string>; body?: object }
  ) => {
    const { method, path } = contracts.find(
      (contract) => contract.operationId === operationId
    )!
    address += 1
    const response = await handlers[operationId](
      new Request(
        `${TEST_ORIGIN}${path.replace(/\{(\w+)\}/g, (_, name: string) => params[name])}`,
        {
          method,
          headers: {
            origin: TEST_ORIGIN,
            cookie,
            'x-forwarded-for': `203.0.113.${address}`,
            [IDEMPOTENCY_KEY_HEADER]: crypto.randomUUID(),
            ...(body && { 'content-type': 'application/json' }),
          },
          body: body && JSON.stringify(body),
        }
      ),
      { params: Promise.resolve(params) }
    )
    cookie = cookiesOf(response, cookie)
    return response
  }
  const act = async (operationId: string, customerId: string, body: object) => {
    const response = await send(operationId, { params: { customerId }, body })
    const { code } = (await response.json()) as Schemas['Problem']
    return { status: response.status, code }
  }
  return {
    startAsCustomer: async () => {
      const response = await send('startDemoVisitor', {})
      expect(response.status).toBe(201)
      const [user] = await t.db
        .select()
        .from(authUser)
        .where(like(authUser.id, 'visitor_%'))
      return (await customerOfUser(t.db, user.id))!
    },
    continueAs: async (persona: string) => {
      const response = await send('signInAsPersona', { body: { persona } })
      expect(response.status).toBe(200)
    },
    page: async (customerId: string) => {
      const response = await send('getOpsCustomer', { params: { customerId } })
      expect(response.status).toBe(200)
      return (await response.json()) as Schemas['OpsCustomer']
    },
    capabilities: async () => {
      const response = await send('getCapabilities', {})
      expect(response.status).toBe(200)
      const { capabilities } = (await response.json()) as {
        capabilities: Schemas['Capabilities']
      }
      return capabilities
    },
    freeze: (customerId: string, expectedVersion: number) =>
      act('freezeCustomer', customerId, {
        expectedVersion,
        reason: 'TAKEOVER_REPORTED',
      }),
    removeSecondFactor: (customerId: string, expectedVersion: number) =>
      act('removeSecondFactor', customerId, {
        expectedVersion,
        checked: 'IN_PERSON',
      }),
  }
}

const statusOf = async (customerId: string) => {
  const [customer] = await t.db
    .select()
    .from(customers)
    .where(eq(customers.id, customerId))
  return customer.status
}

describe('freezing an account in the demo', () => {
  it('leaves the people alone whom every visitor shares', async () => {
    const visitor = browser()
    await visitor.continueAs('riley')
    for (const userId of [
      'persona_jordan_lee',
      'persona_dana_ortiz',
      worldCustomer('kofi').id,
    ]) {
      const { id, version } = (await customerOfUser(t.db, userId))!
      const { actions } = await visitor.page(id)
      // The page says so next to the button, and the server holds to it
      expect(actions.freeze, userId).toMatchObject({
        allowed: false,
        reason: 'DEMO_PERSON_FIXED',
        message: expect.stringContaining('Try it on Casey Wells'),
      })
      expect(await visitor.freeze(id, version), userId).toEqual({
        status: 403,
        code: 'DEMO_PERSON_FIXED',
      })
      expect(await statusOf(id)).toBe('active')
    }
  })

  it('is there to be tried on Casey Wells, by every visitor and from both sides', async () => {
    const { id, version } = (await customerOfUser(t.db, FREEZABLE_PERSONA_ID))!
    const casey = browser()
    await casey.continueAs('casey')
    expect((await casey.capabilities()).withdraw).toEqual({ allowed: true })

    const staff = browser()
    await staff.continueAs('riley')
    expect((await staff.page(id)).actions.freeze).toEqual({ allowed: true })
    expect((await staff.freeze(id, version)).status).toBe(200)
    expect(await statusOf(id)).toBe('restricted')

    // Signed out by it, and in again to look: the app is paused
    await casey.continueAs('casey')
    expect((await casey.capabilities()).withdraw).toEqual({
      allowed: false,
      reason: 'ACCOUNT_RESTRICTED',
    })
  })

  it('is for the browser in which the customer was started', async () => {
    const visitor = browser()
    const { id, version } = await visitor.startAsCustomer()
    const [journey] = await t.db
      .select()
      .from(demoJourneys)
      .where(eq(demoJourneys.recordId, id))
    expect(journey).toMatchObject({ recordType: 'customer' })

    const other = browser()
    await other.continueAs('riley')
    expect((await other.page(id)).actions.freeze).toMatchObject({
      allowed: false,
      reason: 'DEMO_OTHER_TOUR',
    })
    expect(await other.freeze(id, version)).toEqual({
      status: 403,
      code: 'DEMO_OTHER_TOUR',
    })

    await visitor.continueAs('riley')
    expect((await visitor.page(id)).actions.freeze).toEqual({ allowed: true })
    expect((await visitor.freeze(id, version)).status).toBe(200)
    expect(await statusOf(id)).toBe('restricted')
  })
})

describe('taking a second factor away in the demo', () => {
  it('leaves everybody alone whom every visitor shares, also who may be frozen', async () => {
    const visitor = browser()
    await visitor.continueAs('morgan')
    for (const userId of ['persona_jordan_lee', FREEZABLE_PERSONA_ID]) {
      const { id, version } = (await customerOfUser(t.db, userId))!
      const { secondFactor } = await visitor.page(id)
      expect(secondFactor.actions.remove, userId).toMatchObject({
        allowed: false,
        reason: 'DEMO_PERSON_FIXED',
      })
      expect(await visitor.removeSecondFactor(id, version), userId).toEqual({
        status: 403,
        code: 'DEMO_PERSON_FIXED',
      })
    }
  })
})
